//! Geometric transformations: Flipping, Rotations.

#[inline]
fn expected_rgba_len(width: u32, height: u32) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
}

#[inline]
fn expected_mask_len(width: u32, height: u32) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    (width as usize).checked_mul(height as usize)
}

/// Flips an RGBA image horizontally in-place.
pub fn flip_horizontal(buffer: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_rgba_len(width, height) else {
        return;
    };
    if buffer.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;

    for y in 0..h {
        let row_start = y * w * 4;
        for x in 0..(w / 2) {
            let left_idx = row_start + x * 4;
            let right_idx = row_start + (w - 1 - x) * 4;

            for i in 0..4 {
                buffer.swap(left_idx + i, right_idx + i);
            }
        }
    }
}

/// Flips an RGBA image vertically in-place.
pub fn flip_vertical(buffer: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_rgba_len(width, height) else {
        return;
    };
    if buffer.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;
    let row_bytes = w * 4;

    for y in 0..(h / 2) {
        let top_row_start = y * row_bytes;
        let bottom_row_start = (h - 1 - y) * row_bytes;

        for x in 0..row_bytes {
            buffer.swap(top_row_start + x, bottom_row_start + x);
        }
    }
}

/// Rotates image 90 degrees clockwise.
/// Note: Output image dimensions are (height, width).
pub fn rotate_90_cw(src: &[u8], dst: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_rgba_len(width, height) else {
        return;
    };
    if src.len() < expected || dst.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;

    for y in 0..h {
        for x in 0..w {
            let src_idx = (y * w + x) * 4;
            // In rotated image: new_x = h - 1 - y, new_y = x, new_width = h
            let dst_idx = (x * h + (h - 1 - y)) * 4;

            dst[dst_idx..dst_idx + 4].copy_from_slice(&src[src_idx..src_idx + 4]);
        }
    }
}

/// Rotates image 180 degrees in-place.
pub fn rotate_180(buffer: &mut [u8]) {
    let valid_len = buffer.len() - (buffer.len() % 4);
    let buf = &mut buffer[..valid_len];
    buf.reverse();
    // buf.reverse() reverses byte order [A, B, G, R] instead of RGBA pixels,
    // so we re-swap back each 4-byte chunk
    for chunk in buf.chunks_exact_mut(4) {
        chunk.swap(0, 3);
        chunk.swap(1, 2);
    }
}

/// Rotates image 270 degrees clockwise (90 deg counter-clockwise).
/// Note: Output image dimensions are (height, width).
pub fn rotate_270_cw(src: &[u8], dst: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_rgba_len(width, height) else {
        return;
    };
    if src.len() < expected || dst.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;

    for y in 0..h {
        for x in 0..w {
            let src_idx = (y * w + x) * 4;
            // In rotated image: new_x = y, new_y = w - 1 - x, new_width = h
            let dst_idx = ((w - 1 - x) * h + y) * 4;

            dst[dst_idx..dst_idx + 4].copy_from_slice(&src[src_idx..src_idx + 4]);
        }
    }
}

/// Flips a 1-channel 8-bit mask horizontally in-place.
pub fn flip_horizontal_mask(mask: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_mask_len(width, height) else {
        return;
    };
    if mask.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;
    for y in 0..h {
        mask[y * w..(y + 1) * w].reverse();
    }
}

/// Flips a 1-channel 8-bit mask vertically in-place.
pub fn flip_vertical_mask(mask: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_mask_len(width, height) else {
        return;
    };
    if mask.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;
    for y in 0..(h / 2) {
        let top_start = y * w;
        let bot_start = (h - 1 - y) * w;
        for x in 0..w {
            mask.swap(top_start + x, bot_start + x);
        }
    }
}

/// Rotates a 1-channel 8-bit mask 90 degrees clockwise.
pub fn rotate_90_cw_mask(src: &[u8], dst: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_mask_len(width, height) else {
        return;
    };
    if src.len() < expected || dst.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;
    for y in 0..h {
        for x in 0..w {
            dst[x * h + (h - 1 - y)] = src[y * w + x];
        }
    }
}

/// Rotates a 1-channel 8-bit mask 180 degrees in-place.
pub fn rotate_180_mask(mask: &mut [u8]) {
    mask.reverse();
}

/// Rotates a 1-channel 8-bit mask 270 degrees clockwise.
pub fn rotate_270_cw_mask(src: &[u8], dst: &mut [u8], width: u32, height: u32) {
    let Some(expected) = expected_mask_len(width, height) else {
        return;
    };
    if src.len() < expected || dst.len() < expected {
        return;
    }

    let w = width as usize;
    let h = height as usize;
    for y in 0..h {
        for x in 0..w {
            dst[(w - 1 - x) * h + y] = src[y * w + x];
        }
    }
}
