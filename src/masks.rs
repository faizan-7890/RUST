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
    let max_steps = (width.max(height) as usize).saturating_mul(4).clamp(1, 16_384);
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

            chunk_curr[0] = ((m_u32 * chunk_curr[0] as u32 + inv_m * chunk_base[0] as u32 + 127) / 255) as u8;
            chunk_curr[1] = ((m_u32 * chunk_curr[1] as u32 + inv_m * chunk_base[1] as u32 + 127) / 255) as u8;
            chunk_curr[2] = ((m_u32 * chunk_curr[2] as u32 + inv_m * chunk_base[2] as u32 + 127) / 255) as u8;
        }
    }
}
