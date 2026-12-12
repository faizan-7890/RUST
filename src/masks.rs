//! Selective adjustment 8-bit alpha mask buffer and radial brush stamp algorithms.

/// Draws a single circular brush stamp with cosine smoothstep feathering falloff onto the 8-bit mask buffer.
pub fn draw_brush_point(
    mask: &mut [u8],
    width: u32,
    height: u32,
    cx: f32,
    cy: f32,
    radius: f32,
    feather: f32,
    opacity: f32,
    erase: bool,
) {
    if width == 0 || height == 0 {
        return;
    }
    let Some(expected_len) = (width as usize).checked_mul(height as usize) else {
        return;
    };
    if mask.len() < expected_len {
        return;
    }
    if !cx.is_finite()
        || !cy.is_finite()
        || !radius.is_finite()
        || !feather.is_finite()
        || !opacity.is_finite()
        || radius <= 0.0
        || opacity <= 0.0
    {
        return;
    }

    let opacity = opacity.clamp(0.0, 1.0);
    let w_i64 = width as i64;
    let h_i64 = height as i64;

    let min_x_f = (cx - radius).floor();
    let max_x_f = (cx + radius).ceil();
    let min_y_f = (cy - radius).floor();
    let max_y_f = (cy + radius).ceil();

    if max_x_f < 0.0 || max_y_f < 0.0 || min_x_f >= width as f32 || min_y_f >= height as f32 {
        return;
    }

    let min_x = (min_x_f.max(0.0) as i64).min(w_i64 - 1) as u32;
    let max_x = (max_x_f.min((w_i64 - 1) as f32) as i64).max(0) as u32;
    let min_y = (min_y_f.max(0.0) as i64).min(h_i64 - 1) as u32;
    let max_y = (max_y_f.min((h_i64 - 1) as f32) as i64).max(0) as u32;

    if min_x > max_x || min_y > max_y {
        return;
    }

    let feather_clamped = feather.clamp(0.01, 0.99);
    let inner_radius = radius * (1.0 - feather_clamped);
    let feather_range = radius - inner_radius;
    let w_usize = width as usize;

    for y in min_y..=max_y {
        let dy = y as f32 - cy;
        let dy_sq = dy * dy;
        let row_off = (y as usize) * w_usize;

        for x in min_x..=max_x {
            let dx = x as f32 - cx;
            let dist = (dx * dx + dy_sq).sqrt();

            if dist <= radius {
                let falloff = if dist <= inner_radius {
                    1.0
                } else {
                    let t = (dist - inner_radius) / feather_range;
                    // Cosine smoothstep bell curve
                    (1.0 + (std::f32::consts::PI * t).cos()) * 0.5
                };

                let delta = ((255.0 * opacity * falloff).round() as i32).clamp(0, 255) as u8;
                if delta == 0 {
                    continue;
                }
                let idx = row_off + (x as usize);

                if erase {
                    mask[idx] = mask[idx].saturating_sub(delta);
                } else {
                    mask[idx] = mask[idx].saturating_add(delta);
                }
            }
        }
    }
}

/// Draws an interpolated stroke line between (x0, y0) and (x1, y1) to prevent gaps during fast cursor sweeps.
pub fn draw_brush_line(
    mask: &mut [u8],
    width: u32,
    height: u32,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    radius: f32,
    feather: f32,
    opacity: f32,
    erase: bool,
) {
    if width == 0
        || height == 0
        || !x0.is_finite()
        || !y0.is_finite()
        || !x1.is_finite()
        || !y1.is_finite()
        || !radius.is_finite()
        || !feather.is_finite()
        || !opacity.is_finite()
        || radius <= 0.0
        || opacity <= 0.0
    {
        return;
    }

    let dx = x1 - x0;
    let dy = y1 - y0;
    let dist = dx.hypot(dy);
    if !dist.is_finite() {
        return;
    }

    // Spacing between stamps: 25% of radius, capped to prevent excessive work on extreme coordinates
    let step_size = (radius * 0.25).max(1.0);
    let max_steps = (width.max(height) as usize)
        .saturating_mul(4)
        .clamp(1, 16_384);
    let steps = ((dist / step_size).ceil() as usize).min(max_steps);

    if steps <= 1 {
        draw_brush_point(mask, width, height, x1, y1, radius, feather, opacity, erase);
        return;
    }

    for i in 0..=steps {
        let t = i as f32 / steps as f32;
        let x = x0 + dx * t;
        let y = y0 + dy * t;
        draw_brush_point(mask, width, height, x, y, radius, feather, opacity, erase);
    }
}

/// Inverts the mask (255 - val).
pub fn invert_mask(mask: &mut [u8]) {
    for val in mask.iter_mut() {
        *val = 255 - *val;
    }
}

/// Clears the mask buffer to zero (no mask active).
pub fn clear_mask(mask: &mut [u8]) {
    mask.fill(0);
}

/// Fills the mask buffer with a constant value.
pub fn fill_mask(mask: &mut [u8], val: u8) {
    mask.fill(val);
}

/// Blends filtered working pixels with original base pixels using the 8-bit alpha mask:
/// Result = (Mask * Filtered + (255 - Mask) * Base) / 255
pub fn composite_with_mask(current: &mut [u8], base: &[u8], mask: &[u8]) {
    if current.len() % 4 != 0 || current.len() != base.len() || mask.len() != current.len() / 4 {
        return;
    }
    for (chunk_curr, (chunk_base, &m)) in current
        .chunks_exact_mut(4)
        .zip(base.chunks_exact(4).zip(mask.iter()))
    {
        if m == 255 {
            // 100% filtered
            continue;
        } else if m == 0 {
            // 0% filtered -> keep original base pixel
            chunk_curr[0] = chunk_base[0];
            chunk_curr[1] = chunk_base[1];
            chunk_curr[2] = chunk_base[2];
        } else {
            let m_u32 = m as u32;
            let inv_m = 255 - m_u32;

            chunk_curr[0] =
                ((m_u32 * chunk_curr[0] as u32 + inv_m * chunk_base[0] as u32 + 127) / 255) as u8;
            chunk_curr[1] =
                ((m_u32 * chunk_curr[1] as u32 + inv_m * chunk_base[1] as u32 + 127) / 255) as u8;
            chunk_curr[2] =
                ((m_u32 * chunk_curr[2] as u32 + inv_m * chunk_base[2] as u32 + 127) / 255) as u8;
        }
    }
}

const RLE_MAGIC: &[u8; 4] = b"RMSK";

/// Compresses an 8-bit alpha mask using PackBits-style run-length encoding.
///
/// Format:
/// - 4-byte magic `"RMSK"`
/// - 4-byte little-endian `u32` uncompressed byte length
/// - Tagged packets:
///   - `0x80 | (run - 2)` (`run` in `2..=129`) followed by 1 repeated byte
///   - `(lit_len - 1)` (`lit_len` in `1..=128`) followed by `lit_len` literal bytes
pub fn compress_mask_rle(mask: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + (mask.len() / 8).min(65_536));
    out.extend_from_slice(RLE_MAGIC);
    let len_u32 = u32::try_from(mask.len()).unwrap_or(u32::MAX);
    out.extend_from_slice(&len_u32.to_le_bytes());

    let mut i = 0;
    while i < mask.len() {
        let byte = mask[i];
        let mut run = 1usize;
        while i + run < mask.len() && run < 129 && mask[i + run] == byte {
            run += 1;
        }

        if run >= 2 {
            out.push(0x80 | ((run - 2) as u8));
            out.push(byte);
            i += run;
        } else {
            let lit_start = i;
            let mut lit_len = 1usize;
            while i + lit_len < mask.len() && lit_len < 128 {
                let next_pos = i + lit_len;
                if next_pos + 1 < mask.len() && mask[next_pos] == mask[next_pos + 1] {
                    break;
                }
                lit_len += 1;
            }
            out.push((lit_len - 1) as u8);
            out.extend_from_slice(&mask[lit_start..lit_start + lit_len]);
            i += lit_len;
        }
    }
    out
}

/// Decompresses an `"RMSK"` RLE-encoded mask buffer, validating exact expected length.
pub fn decompress_mask_rle(encoded: &[u8], expected_len: usize) -> Result<Vec<u8>, String> {
    if encoded.len() < 8 {
        return Err("Mask RLE payload is too short".to_string());
    }
    if &encoded[0..4] != RLE_MAGIC {
        return Err("Invalid mask RLE magic header".to_string());
    }
    let declared_len =
        u32::from_le_bytes([encoded[4], encoded[5], encoded[6], encoded[7]]) as usize;
    if declared_len != expected_len {
        return Err(format!(
            "Mask RLE length mismatch: expected {expected_len}, got {declared_len}"
        ));
    }

    let mut out = Vec::with_capacity(expected_len);
    let mut i = 8;
    while i < encoded.len() {
        let tag = encoded[i];
        i += 1;
        if tag & 0x80 != 0 {
            if i >= encoded.len() {
                return Err("Truncated RLE repeat packet".to_string());
            }
            let count = ((tag & 0x7F) as usize) + 2;
            let val = encoded[i];
            i += 1;
            if out.len().saturating_add(count) > expected_len {
                return Err("Mask RLE output exceeds expected length".to_string());
            }
            out.resize(out.len() + count, val);
        } else {
            let count = (tag as usize) + 1;
            if i.saturating_add(count) > encoded.len() {
                return Err("Truncated RLE literal packet".to_string());
            }
            if out.len().saturating_add(count) > expected_len {
                return Err("Mask RLE output exceeds expected length".to_string());
            }
            out.extend_from_slice(&encoded[i..i + count]);
            i += count;
        }
    }

    if out.len() != expected_len {
        return Err(format!(
            "Incomplete mask RLE stream: decoded {} of {} bytes",
            out.len(),
            expected_len
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mask_rle_round_trip_sparse_and_mixed() {
        let mut sparse = vec![0u8; 4096];
        for i in 500..650 {
            sparse[i] = (i % 251) as u8;
        }
        sparse[1000..1500].fill(255);
        let encoded = compress_mask_rle(&sparse);
        assert!(encoded.len() < sparse.len() / 5);
        let decoded = decompress_mask_rle(&encoded, sparse.len()).expect("valid RLE");
        assert_eq!(decoded, sparse);
    }

    #[test]
    fn test_mask_rle_rejects_corrupt_or_mismatched() {
        let encoded = compress_mask_rle(&[0, 0, 255, 128]);
        assert!(decompress_mask_rle(&encoded, 5).is_err());
        assert!(decompress_mask_rle(b"BAD!", 4).is_err());
        assert!(decompress_mask_rle(&encoded[..encoded.len() - 1], 4).is_err());
    }

    #[test]
    fn test_draw_brush_zero_dims_safe() {
        let mut mask = vec![0u8; 4];
        draw_brush_point(&mut mask, 0, 10, 5.0, 5.0, 10.0, 0.5, 1.0, false);
        draw_brush_point(&mut mask, 10, 0, 5.0, 5.0, 10.0, 0.5, 1.0, false);
        assert_eq!(mask, vec![0u8; 4]);
    }
}
