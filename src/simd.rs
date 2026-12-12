//! WebAssembly SIMD128 Vectorized Image Processing Kernels.
//!
//! Processes 16 color subpixel bytes (4 full RGBA pixels) in parallel
//! using 128-bit vector registers (`core::arch::wasm32::*`).

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
use core::arch::wasm32::*;

/// Checks whether SIMD128 instructions are active at compile-time.
pub fn is_simd_supported() -> bool {
    cfg!(all(target_arch = "wasm32", target_feature = "simd128"))
}

/// Vectorized Brightness Adjustment (Processes 4 pixels / 16 bytes per instruction).
pub fn simd_apply_brightness(buffer: &mut [u8], value: f32) {
    if buffer.len() % 4 != 0 || !value.is_finite() {
        return;
    }

    let int_val = value.clamp(-255.0, 255.0).round() as i32;
    if int_val == 0 {
        return;
    }

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let abs_val = int_val.unsigned_abs().min(255) as u8;
        // Construct mask to apply delta only to R, G, B channels and 0 to Alpha
        let delta_vec = u8x16(
            abs_val, abs_val, abs_val, 0, abs_val, abs_val, abs_val, 0, abs_val, abs_val, abs_val,
            0, abs_val, abs_val, abs_val, 0,
        );

        let mut chunks = buffer.chunks_exact_mut(16);
        if int_val > 0 {
            for chunk in chunks.by_ref() {
                // SAFETY: chunks_exact_mut(16) guarantees 16 readable/writable bytes; v128_load/store accept unaligned pointers.
                unsafe {
                    let v = v128_load(chunk.as_ptr() as *const v128);
                    let res = u8x16_add_sat(v, delta_vec);
                    v128_store(chunk.as_mut_ptr() as *mut v128, res);
                }
            }
        } else {
            for chunk in chunks.by_ref() {
                // SAFETY: chunks_exact_mut(16) guarantees 16 readable/writable bytes; v128_load/store accept unaligned pointers.
                unsafe {
                    let v = v128_load(chunk.as_ptr() as *const v128);
                    let res = u8x16_sub_sat(v, delta_vec);
                    v128_store(chunk.as_mut_ptr() as *mut v128, res);
                }
            }
        }

        // Remainder scalar pass
        let remainder = chunks.into_remainder();
        for chunk in remainder.chunks_exact_mut(4) {
            chunk[0] = (chunk[0] as i32 + int_val).clamp(0, 255) as u8;
            chunk[1] = (chunk[1] as i32 + int_val).clamp(0, 255) as u8;
            chunk[2] = (chunk[2] as i32 + int_val).clamp(0, 255) as u8;
        }
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for chunk in buffer.chunks_exact_mut(4) {
            chunk[0] = (chunk[0] as i32 + int_val).clamp(0, 255) as u8;
            chunk[1] = (chunk[1] as i32 + int_val).clamp(0, 255) as u8;
            chunk[2] = (chunk[2] as i32 + int_val).clamp(0, 255) as u8;
        }
    }
}

/// Vectorized Inversion (XOR with 0xFF on RGB channels, preserving Alpha).
pub fn simd_apply_invert(buffer: &mut [u8]) {
    if buffer.len() % 4 != 0 {
        return;
    }

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let invert_mask = u8x16(
            0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF,
            0xFF, 0x00,
        );

        let mut chunks = buffer.chunks_exact_mut(16);
        for chunk in chunks.by_ref() {
            // SAFETY: chunks_exact_mut(16) guarantees 16 readable/writable bytes; v128_load/store accept unaligned pointers.
            unsafe {
                let v = v128_load(chunk.as_ptr() as *const v128);
                let res = v128_xor(v, invert_mask);
                v128_store(chunk.as_mut_ptr() as *mut v128, res);
            }
        }

        let remainder = chunks.into_remainder();
        for chunk in remainder.chunks_exact_mut(4) {
            chunk[0] = 255 - chunk[0];
            chunk[1] = 255 - chunk[1];
            chunk[2] = 255 - chunk[2];
        }
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for chunk in buffer.chunks_exact_mut(4) {
            chunk[0] = 255 - chunk[0];
            chunk[1] = 255 - chunk[1];
            chunk[2] = 255 - chunk[2];
        }
    }
}

/// Vectorized Grayscale (Uses fixed-point integer weighting: (77*R + 150*G + 29*B) >> 8).
pub fn simd_apply_grayscale(buffer: &mut [u8]) {
    if buffer.len() % 4 != 0 {
        return;
    }

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let weights = i16x8(77, 150, 29, 0, 77, 150, 29, 0);
        let rgb_mask_u8 = u8x16(
            0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF,
            0xFF, 0x00,
        );
        // Pick luminance bytes (0, 2, 4, 6) into RGB lanes; index >= 16 zeros Alpha before bitselect.
        let lum_swizzle = u8x16(0, 0, 0, 128, 2, 2, 2, 128, 4, 4, 4, 128, 6, 6, 6, 128);

        let mut chunks = buffer.chunks_exact_mut(16);
        for chunk in chunks.by_ref() {
            // SAFETY: chunks_exact_mut(16) guarantees 16 readable/writable bytes; v128_load/store accept unaligned pointers.
            let v = unsafe { v128_load(chunk.as_ptr() as *const v128) };

            let low = i16x8_extend_low_u8x16(v);
            let high = i16x8_extend_high_u8x16(v);

            let dot_low = i32x4_dot_i16x8(low, weights);
            let sum_low = i32x4_add(dot_low, i32x4_shuffle::<1, 0, 3, 2>(dot_low, dot_low));
            let lum_low = i32x4_shr(sum_low, 8);

            let dot_high = i32x4_dot_i16x8(high, weights);
            let sum_high = i32x4_add(dot_high, i32x4_shuffle::<1, 0, 3, 2>(dot_high, dot_high));
            let lum_high = i32x4_shr(sum_high, 8);

            let lums_i16 = i16x8_narrow_i32x4(lum_low, lum_high);
            let lums_u8 = u8x16_narrow_i16x8(lums_i16, lums_i16);
            let gray_rgb = u8x16_swizzle(lums_u8, lum_swizzle);
            let gray_vec = v128_bitselect(gray_rgb, v, rgb_mask_u8);

            // SAFETY: chunk is 16 writable bytes.
            unsafe {
                v128_store(chunk.as_mut_ptr() as *mut v128, gray_vec);
            }
        }

        let remainder = chunks.into_remainder();
        for chunk in remainder.chunks_exact_mut(4) {
            let gray =
                ((chunk[0] as i32 * 77 + chunk[1] as i32 * 150 + chunk[2] as i32 * 29) >> 8) as u8;
            chunk[0] = gray;
            chunk[1] = gray;
            chunk[2] = gray;
        }
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for chunk in buffer.chunks_exact_mut(4) {
            let gray =
                ((chunk[0] as i32 * 77 + chunk[1] as i32 * 150 + chunk[2] as i32 * 29) >> 8) as u8;
            chunk[0] = gray;
            chunk[1] = gray;
            chunk[2] = gray;
        }
    }
}

/// Vectorized Unsharp Masking (Calculates orig + amount * (orig - blur)).
pub fn simd_unsharp_mask(buffer: &mut [u8], blurred: &[u8], amount: f32, threshold: u8) {
    if buffer.len() % 4 != 0 || buffer.len() != blurred.len() || !amount.is_finite() {
        return;
    }

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let thresh = threshold as i32;
        let thresh_vec = i16x8_splat(threshold as i16);
        let amount_vec = f32x4_splat(amount);
        let zero_f = f32x4_splat(0.0);
        let max_f = f32x4_splat(255.0);
        let rgb_mask_i16 = i16x8(-1, -1, -1, 0, -1, -1, -1, 0);

        let mut chunks_buf = buffer.chunks_exact_mut(16);
        let mut chunks_blur = blurred.chunks_exact(16);

        #[inline(always)]
        fn sharpen_i16x8(
            orig: v128,
            diff: v128,
            amount_vec: v128,
            zero_f: v128,
            max_f: v128,
            thresh_vec: v128,
            rgb_mask_i16: v128,
        ) -> v128 {
            let o0 = f32x4_convert_i32x4(i32x4_extend_low_i16x8(orig));
            let d0 = f32x4_convert_i32x4(i32x4_extend_low_i16x8(diff));
            let r0 = f32x4_min(
                f32x4_max(f32x4_add(o0, f32x4_mul(d0, amount_vec)), zero_f),
                max_f,
            );
            let i0 = i32x4_trunc_sat_f32x4(r0);

            let o1 = f32x4_convert_i32x4(i32x4_extend_high_i16x8(orig));
            let d1 = f32x4_convert_i32x4(i32x4_extend_high_i16x8(diff));
            let r1 = f32x4_min(
                f32x4_max(f32x4_add(o1, f32x4_mul(d1, amount_vec)), zero_f),
                max_f,
            );
            let i1 = i32x4_trunc_sat_f32x4(r1);

            let sharp = i16x8_narrow_i32x4(i0, i1);
            let mask = v128_and(i16x8_ge(i16x8_abs(diff), thresh_vec), rgb_mask_i16);
            v128_bitselect(sharp, orig, mask)
        }

        for (chunk_b, chunk_bl) in chunks_buf.by_ref().zip(chunks_blur.by_ref()) {
            // SAFETY: chunks_exact_mut(16) / chunks_exact(16) guarantee 16 valid bytes.
            let (v_orig, v_blur) = unsafe {
                (
                    v128_load(chunk_b.as_ptr() as *const v128),
                    v128_load(chunk_bl.as_ptr() as *const v128),
                )
            };

            let orig_low = i16x8_extend_low_u8x16(v_orig);
            let blur_low = i16x8_extend_low_u8x16(v_blur);
            let diff_low = i16x8_sub(orig_low, blur_low);

            let orig_high = i16x8_extend_high_u8x16(v_orig);
            let blur_high = i16x8_extend_high_u8x16(v_blur);
            let diff_high = i16x8_sub(orig_high, blur_high);

            let res_low = sharpen_i16x8(
                orig_low,
                diff_low,
                amount_vec,
                zero_f,
                max_f,
                thresh_vec,
                rgb_mask_i16,
            );
            let res_high = sharpen_i16x8(
                orig_high,
                diff_high,
                amount_vec,
                zero_f,
                max_f,
                thresh_vec,
                rgb_mask_i16,
            );

            let res = u8x16_narrow_i16x8(res_low, res_high);
            // SAFETY: chunk_b is 16 writable bytes.
            unsafe {
                v128_store(chunk_b.as_mut_ptr() as *mut v128, res);
            }
        }

        // Scalar remainder pass for trailing 1-3 pixels
        let rem_b = chunks_buf.into_remainder();
        let rem_bl = chunks_blur.remainder();
        for (orig, blur) in rem_b.chunks_exact_mut(4).zip(rem_bl.chunks_exact(4)) {
            for c in 0..3 {
                let d = orig[c] as i32 - blur[c] as i32;
                if d.abs() >= thresh {
                    orig[c] = (orig[c] as f32 + amount * d as f32).clamp(0.0, 255.0) as u8;
                }
            }
        }
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let thresh = threshold as i32;
        for (orig, blur) in buffer.chunks_exact_mut(4).zip(blurred.chunks_exact(4)) {
            for c in 0..3 {
                let diff = orig[c] as i32 - blur[c] as i32;
                if diff.abs() >= thresh {
                    orig[c] = (orig[c] as f32 + amount * diff as f32).clamp(0.0, 255.0) as u8;
                }
            }
        }
    }
}

/// Vectorized Mask Compositing (Blends 4 RGBA pixels at a time with 8-bit alpha mask).
pub fn simd_mask_composite(current: &mut [u8], base: &[u8], mask: &[u8]) {
    if current.len() % 4 != 0 || current.len() != base.len() || mask.len() != current.len() / 4 {
        return;
    }

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let c128 = u16x8_splat(128);
        let rgb_mask_u8 = u8x16(
            0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0xFF, 0x00, 0xFF, 0xFF,
            0xFF, 0x00,
        );

        let mut chunks_curr = current.chunks_exact_mut(16);
        let mut chunks_base = base.chunks_exact(16);
        let mut chunks_mask = mask.chunks_exact(4);

        for ((chunk_c, chunk_b), m_4) in chunks_curr
            .by_ref()
            .zip(chunks_base.by_ref())
            .zip(chunks_mask.by_ref())
        {
            let m0 = m_4[0];
            let m1 = m_4[1];
            let m2 = m_4[2];
            let m3 = m_4[3];

            // If all 4 pixels are 100% masked, skip blending
            if m0 == 255 && m1 == 255 && m2 == 255 && m3 == 255 {
                continue;
            }
            // If all 4 pixels are 0% masked, copy base RGB directly while preserving current alpha
            if m0 == 0 && m1 == 0 && m2 == 0 && m3 == 0 {
                // SAFETY: chunks_exact(16) guarantees 16 valid bytes.
                unsafe {
                    let vc = v128_load(chunk_c.as_ptr() as *const v128);
                    let vb = v128_load(chunk_b.as_ptr() as *const v128);
                    let res = v128_bitselect(vb, vc, rgb_mask_u8);
                    v128_store(chunk_c.as_mut_ptr() as *mut v128, res);
                }
                continue;
            }

            // SAFETY: chunks_exact(16) guarantees 16 valid bytes.
            let (v_curr, v_base) = unsafe {
                (
                    v128_load(chunk_c.as_ptr() as *const v128),
                    v128_load(chunk_b.as_ptr() as *const v128),
                )
            };

            // Unsigned 16-bit weights for pixels 0 & 1 (max product = 255*255 = 65025 <= u16::MAX)
            let w_low = u16x8(
                m0 as u16, m0 as u16, m0 as u16, 255, m1 as u16, m1 as u16, m1 as u16, 255,
            );
            let inv_w_low = u16x8(
                (255 - m0) as u16,
                (255 - m0) as u16,
                (255 - m0) as u16,
                0,
                (255 - m1) as u16,
                (255 - m1) as u16,
                (255 - m1) as u16,
                0,
            );

            // Unsigned 16-bit weights for pixels 2 & 3
            let w_high = u16x8(
                m2 as u16, m2 as u16, m2 as u16, 255, m3 as u16, m3 as u16, m3 as u16, 255,
            );
            let inv_w_high = u16x8(
                (255 - m2) as u16,
                (255 - m2) as u16,
                (255 - m2) as u16,
                0,
                (255 - m3) as u16,
                (255 - m3) as u16,
                (255 - m3) as u16,
                0,
            );

            // Exact unsigned divide-by-255 with rounding: ((x + 128) + ((x + 128) >> 8)) >> 8
            // Max intermediate sum: 65025 + 128 + 254 = 65407 <= 65535 (never overflows u16).
            let curr_low = u16x8_extend_low_u8x16(v_curr);
            let base_low = u16x8_extend_low_u8x16(v_base);
            let blend_low = u16x8_add(u16x8_mul(curr_low, w_low), u16x8_mul(base_low, inv_w_low));
            let t_low = u16x8_add(blend_low, c128);
            let res_low = u16x8_shr(u16x8_add(t_low, u16x8_shr(t_low, 8)), 8);

            let curr_high = u16x8_extend_high_u8x16(v_curr);
            let base_high = u16x8_extend_high_u8x16(v_base);
            let blend_high = u16x8_add(
                u16x8_mul(curr_high, w_high),
                u16x8_mul(base_high, inv_w_high),
            );
            let t_high = u16x8_add(blend_high, c128);
            let res_high = u16x8_shr(u16x8_add(t_high, u16x8_shr(t_high, 8)), 8);

            // res_low/res_high are in 0..=255 so signed i16 narrow to u8x16 preserves exact bytes;
            // bitselect preserves v_curr's alpha channel untouched.
            let blended = u8x16_narrow_i16x8(res_low, res_high);
            let res = v128_bitselect(blended, v_curr, rgb_mask_u8);
            // SAFETY: chunk_c is 16 writable bytes.
            unsafe {
                v128_store(chunk_c.as_mut_ptr() as *mut v128, res);
            }
        }

        let rem_c = chunks_curr.into_remainder();
        let rem_b = chunks_base.remainder();
        let rem_m = chunks_mask.remainder();

        for ((chunk_c, chunk_b), &m) in rem_c
            .chunks_exact_mut(4)
            .zip(rem_b.chunks_exact(4))
            .zip(rem_m.iter())
        {
            if m == 255 {
                continue;
            } else if m == 0 {
                chunk_c[0] = chunk_b[0];
                chunk_c[1] = chunk_b[1];
                chunk_c[2] = chunk_b[2];
            } else {
                let m_u32 = m as u32;
                let inv_m = 255 - m_u32;
                chunk_c[0] =
                    ((m_u32 * chunk_c[0] as u32 + inv_m * chunk_b[0] as u32 + 127) / 255) as u8;
                chunk_c[1] =
                    ((m_u32 * chunk_c[1] as u32 + inv_m * chunk_b[1] as u32 + 127) / 255) as u8;
                chunk_c[2] =
                    ((m_u32 * chunk_c[2] as u32 + inv_m * chunk_b[2] as u32 + 127) / 255) as u8;
            }
        }
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for (chunk_curr, (chunk_base, &m)) in current
            .chunks_exact_mut(4)
            .zip(base.chunks_exact(4).zip(mask.iter()))
        {
            if m == 255 {
                continue;
            } else if m == 0 {
                chunk_curr[0] = chunk_base[0];
                chunk_curr[1] = chunk_base[1];
                chunk_curr[2] = chunk_base[2];
            } else {
                let m_u32 = m as u32;
                let inv_m = 255 - m_u32;
                chunk_curr[0] =
                    ((m_u32 * chunk_curr[0] as u32 + inv_m * chunk_base[0] as u32 + 127) / 255)
                        as u8;
                chunk_curr[1] =
                    ((m_u32 * chunk_curr[1] as u32 + inv_m * chunk_base[1] as u32 + 127) / 255)
                        as u8;
                chunk_curr[2] =
                    ((m_u32 * chunk_curr[2] as u32 + inv_m * chunk_base[2] as u32 + 127) / 255)
                        as u8;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_simd_grayscale_preserves_alpha() {
        let mut buf = vec![
            100, 150, 200, 180, 10, 20, 30, 0, 255, 255, 255, 255, 0, 0, 0, 42, 60, 120, 180, 99,
        ];
        simd_apply_grayscale(&mut buf);
        assert_eq!(buf[3], 180);
        assert_eq!(buf[7], 0);
        assert_eq!(buf[11], 255);
        assert_eq!(buf[15], 42);
        assert_eq!(buf[19], 99);
        assert_eq!(buf[0], buf[1]);
        assert_eq!(buf[1], buf[2]);
    }

    #[test]
    fn test_simd_mask_composite_alpha_and_bright_pixels() {
        let mut curr = vec![
            255, 240, 200, 255, 255, 255, 255, 128, 200, 100, 50, 200, 0, 0, 0, 255, 250, 250, 250,
            77,
        ];
        let base = vec![
            10, 20, 30, 255, 255, 255, 255, 255, 0, 0, 0, 255, 200, 150, 100, 255, 10, 10, 10, 255,
        ];
        let mask = vec![0, 255, 128, 0, 200];
        simd_mask_composite(&mut curr, &base, &mask);
        assert_eq!(&curr[0..4], &[10, 20, 30, 255]);
        assert_eq!(&curr[4..8], &[255, 255, 255, 128]);
        assert_eq!(curr[11], 200);
        assert_eq!(curr[19], 77);
    }

    #[test]
    fn test_simd_brightness_non_finite_noop() {
        let orig = vec![10, 20, 30, 255];
        let mut buf = orig.clone();
        simd_apply_brightness(&mut buf, f32::NAN);
        assert_eq!(buf, orig);
        simd_apply_brightness(&mut buf, f32::NEG_INFINITY);
        assert_eq!(buf, orig);
    }
}
