//! 3D Look-Up Table (LUT) parser and real-time Trilinear Interpolation engine.
//!
//! Supports standard Adobe / DaVinci Resolve `.cube` ASCII files and procedural film emulations.

const MIN_LUT_SIZE: usize = 2;
const MAX_LUT_SIZE: usize = 256;

pub struct Lut3D {
    pub title: String,
    pub size: usize,
    pub data: Vec<f32>, // Flat array of [r, g, b] * size^3
    domain_min: [f32; 3],
    domain_max: [f32; 3],
}

impl Lut3D {
    pub fn new(size: usize, title: String) -> Self {
        let clamped_size = size.clamp(MIN_LUT_SIZE, MAX_LUT_SIZE);
        let total = clamped_size
            .checked_mul(clamped_size)
            .and_then(|s2| s2.checked_mul(clamped_size))
            .and_then(|s3| s3.checked_mul(3))
            .expect("3D LUT allocation size overflow");
        Self {
            title,
            size: clamped_size,
            data: vec![0.0f32; total],
            domain_min: [0.0, 0.0, 0.0],
            domain_max: [1.0, 1.0, 1.0],
        }
    }

    /// Parses an industry-standard ASCII `.cube` file.
    pub fn parse_cube(content: &str) -> Result<Self, String> {
        let mut size: Option<usize> = None;
        let mut title = String::from("Custom LUT");
        let mut domain_min = [0.0f32; 3];
        let mut domain_max = [1.0f32; 3];
        let mut table_data: Vec<f32> = Vec::new();

        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }

            let mut parts = trimmed.split_whitespace();
            let first = parts.next().unwrap_or("");

            match first {
                "LUT_3D_SIZE" => {
                    if size.is_some() {
                        return Err("Duplicate LUT_3D_SIZE directive".to_string());
                    }
                    let size_str = parts
                        .next()
                        .ok_or_else(|| "Missing argument for LUT_3D_SIZE".to_string())?;
                    if parts.next().is_some() {
                        return Err("Unexpected extra arguments for LUT_3D_SIZE".to_string());
                    }
                    let parsed = size_str.parse::<usize>().map_err(|e| e.to_string())?;
                    if !(MIN_LUT_SIZE..=MAX_LUT_SIZE).contains(&parsed) {
                        return Err(format!(
                            "LUT_3D_SIZE {} out of supported range {}..={}",
                            parsed, MIN_LUT_SIZE, MAX_LUT_SIZE
                        ));
                    }
                    size = Some(parsed);
                }
                "LUT_1D_SIZE" => {
                    return Err("1D LUT files (LUT_1D_SIZE) are not supported".to_string());
                }
                "TITLE" => {
                    let rest = trimmed["TITLE".len()..].trim();
                    if rest.is_empty() {
                        return Err("Missing argument for TITLE".to_string());
                    }
                    title = rest.trim_matches('"').to_string();
                }
                "DOMAIN_MIN" => {
                    let r_s = parts
                        .next()
                        .ok_or_else(|| "Invalid DOMAIN_MIN".to_string())?;
                    let g_s = parts
                        .next()
                        .ok_or_else(|| "Invalid DOMAIN_MIN".to_string())?;
                    let b_s = parts
                        .next()
                        .ok_or_else(|| "Invalid DOMAIN_MIN".to_string())?;
                    if parts.next().is_some() {
                        return Err("Unexpected extra arguments for DOMAIN_MIN".to_string());
                    }
                    let r = r_s.parse::<f32>().map_err(|e| e.to_string())?;
                    let g = g_s.parse::<f32>().map_err(|e| e.to_string())?;
                    let b = b_s.parse::<f32>().map_err(|e| e.to_string())?;
                    if !r.is_finite() || !g.is_finite() || !b.is_finite() {
                        return Err("Non-finite DOMAIN_MIN values".to_string());
                    }
                    domain_min = [r, g, b];
                }
                "DOMAIN_MAX" => {
                    let r_s = parts
                        .next()
                        .ok_or_else(|| "Invalid DOMAIN_MAX".to_string())?;
                    let g_s = parts
                        .next()
                        .ok_or_else(|| "Invalid DOMAIN_MAX".to_string())?;
                    let b_s = parts
                        .next()
                        .ok_or_else(|| "Invalid DOMAIN_MAX".to_string())?;
                    if parts.next().is_some() {
                        return Err("Unexpected extra arguments for DOMAIN_MAX".to_string());
                    }
                    let r = r_s.parse::<f32>().map_err(|e| e.to_string())?;
                    let g = g_s.parse::<f32>().map_err(|e| e.to_string())?;
                    let b = b_s.parse::<f32>().map_err(|e| e.to_string())?;
                    if !r.is_finite() || !g.is_finite() || !b.is_finite() {
                        return Err("Non-finite DOMAIN_MAX values".to_string());
                    }
                    domain_max = [r, g, b];
                }
                _ => {
                    // Must be a float triplet: "r g b"
                    let g_s = parts
                        .next()
                        .ok_or_else(|| format!("Malformed line in .cube file: {}", trimmed))?;
                    let b_s = parts
                        .next()
                        .ok_or_else(|| format!("Malformed line in .cube file: {}", trimmed))?;
                    if parts.next().is_some() {
                        return Err(format!("Unexpected extra token on line: {}", trimmed));
                    }
                    let r = first
                        .parse::<f32>()
                        .map_err(|e| format!("Invalid LUT float: {}", e))?;
                    let g = g_s
                        .parse::<f32>()
                        .map_err(|e| format!("Invalid LUT float: {}", e))?;
                    let b = b_s
                        .parse::<f32>()
                        .map_err(|e| format!("Invalid LUT float: {}", e))?;
                    if !r.is_finite() || !g.is_finite() || !b.is_finite() {
                        return Err("Non-finite float value in LUT table".to_string());
                    }
                    table_data.push(r);
                    table_data.push(g);
                    table_data.push(b);
                }
            }
        }

        for c in 0..3 {
            if domain_max[c] <= domain_min[c] {
                return Err(
                    "Invalid LUT domain: DOMAIN_MAX must be greater than DOMAIN_MIN".to_string(),
                );
            }
        }

        let size = size.ok_or_else(|| "Missing LUT_3D_SIZE".to_string())?;
        let expected_floats = size
            .checked_mul(size)
            .and_then(|s2| s2.checked_mul(size))
            .and_then(|s3| s3.checked_mul(3))
            .ok_or_else(|| "LUT_3D_SIZE arithmetic overflow".to_string())?;

        if table_data.len() != expected_floats {
            return Err(format!(
                "Mismatched LUT data: expected {} values, found {}",
                expected_floats,
                table_data.len()
            ));
        }

        Ok(Self {
            title,
            size,
            data: table_data,
            domain_min,
            domain_max,
        })
    }

    #[inline]
    fn has_valid_table(&self) -> bool {
        if self.size < MIN_LUT_SIZE {
            return false;
        }
        let Some(expected) = self
            .size
            .checked_mul(self.size)
            .and_then(|s2| s2.checked_mul(self.size))
            .and_then(|s3| s3.checked_mul(3))
        else {
            return false;
        };
        self.data.len() >= expected
    }

    /// High-throughput Trilinear 3D Interpolation.
    /// Maps input color (r, g, b) in [0.0, 1.0] to interpolated output color.
    #[inline(always)]
    pub fn sample_trilinear(&self, r: f32, g: f32, b: f32) -> (f32, f32, f32) {
        if !self.has_valid_table() {
            return (r, g, b);
        }
        let n = self.size;
        let n_sub_1 = (n - 1) as f32;

        let r_in = if r.is_finite() { r } else { 0.0 };
        let g_in = if g.is_finite() { g } else { 0.0 };
        let b_in = if b.is_finite() { b } else { 0.0 };

        let span_r = (self.domain_max[0] - self.domain_min[0]).max(1e-6);
        let span_g = (self.domain_max[1] - self.domain_min[1]).max(1e-6);
        let span_b = (self.domain_max[2] - self.domain_min[2]).max(1e-6);

        let nr = ((r_in - self.domain_min[0]) / span_r).clamp(0.0, 1.0);
        let ng = ((g_in - self.domain_min[1]) / span_g).clamp(0.0, 1.0);
        let nb = ((b_in - self.domain_min[2]) / span_b).clamp(0.0, 1.0);

        let x = (nr * n_sub_1).min(n_sub_1);
        let y = (ng * n_sub_1).min(n_sub_1);
        let z = (nb * n_sub_1).min(n_sub_1);

        let x0 = x.floor() as usize;
        let y0 = y.floor() as usize;
        let z0 = z.floor() as usize;

        let x1 = (x0 + 1).min(n - 1);
        let y1 = (y0 + 1).min(n - 1);
        let z1 = (z0 + 1).min(n - 1);

        let u = x - x0 as f32;
        let v = y - y0 as f32;
        let w = z - z0 as f32;

        let inv_u = 1.0 - u;
        let inv_v = 1.0 - v;
        let inv_w = 1.0 - w;

        // Flat indexing: (z * N * N + y * N + x) * 3
        let n_sq = n * n;
        let get_rgb = |xi: usize, yi: usize, zi: usize| -> (f32, f32, f32) {
            let idx = (zi * n_sq + yi * n + xi) * 3;
            (self.data[idx], self.data[idx + 1], self.data[idx + 2])
        };

        let c000 = get_rgb(x0, y0, z0);
        let c100 = get_rgb(x1, y0, z0);
        let c010 = get_rgb(x0, y1, z0);
        let c110 = get_rgb(x1, y1, z0);
        let c001 = get_rgb(x0, y0, z1);
        let c101 = get_rgb(x1, y0, z1);
        let c011 = get_rgb(x0, y1, z1);
        let c111 = get_rgb(x1, y1, z1);

        let w000 = inv_u * inv_v * inv_w;
        let w100 = u * inv_v * inv_w;
        let w010 = inv_u * v * inv_w;
        let w110 = u * v * inv_w;
        let w001 = inv_u * inv_v * w;
        let w101 = u * inv_v * w;
        let w011 = inv_u * v * w;
        let w111 = u * v * w;

        let out_r = c000.0 * w000
            + c100.0 * w100
            + c010.0 * w010
            + c110.0 * w110
            + c001.0 * w001
            + c101.0 * w101
            + c011.0 * w011
            + c111.0 * w111;

        let out_g = c000.1 * w000
            + c100.1 * w100
            + c010.1 * w010
            + c110.1 * w110
            + c001.1 * w001
            + c101.1 * w101
            + c011.1 * w011
            + c111.1 * w111;

        let out_b = c000.2 * w000
            + c100.2 * w100
            + c010.2 * w010
            + c110.2 * w110
            + c001.2 * w001
            + c101.2 * w101
            + c011.2 * w011
            + c111.2 * w111;

        (out_r, out_g, out_b)
    }

    /// Procedural Preset: Teal & Orange Blockbuster Grade
    pub fn preset_teal_orange() -> Self {
        let size = 17;
        let mut lut = Self::new(size, "Teal & Orange".to_string());
        for z in 0..size {
            let b_in = z as f32 / (size - 1) as f32;
            for y in 0..size {
                let g_in = y as f32 / (size - 1) as f32;
                for x in 0..size {
                    let r_in = x as f32 / (size - 1) as f32;

                    let lum = 0.299 * r_in + 0.587 * g_in + 0.114 * b_in;
                    // Shadows pushed to teal (cyan-blue), highlights to orange
                    let shadow_weight = (1.0 - lum).powf(1.4);
                    let highlight_weight = lum.powf(1.2);

                    let r_out =
                        (r_in + 0.25 * highlight_weight - 0.05 * shadow_weight).clamp(0.0, 1.0);
                    let g_out =
                        (g_in + 0.08 * highlight_weight + 0.05 * shadow_weight).clamp(0.0, 1.0);
                    let b_out =
                        (b_in - 0.15 * highlight_weight + 0.25 * shadow_weight).clamp(0.0, 1.0);

                    let idx = (z * size * size + y * size + x) * 3;
                    lut.data[idx] = r_out;
                    lut.data[idx + 1] = g_out;
                    lut.data[idx + 2] = b_out;
                }
            }
        }
        lut
    }

    /// Procedural Preset: Kodak Portra 400 Vintage Film Emulation
    pub fn preset_kodak_portra() -> Self {
        let size = 17;
        let mut lut = Self::new(size, "Kodak Portra 400".to_string());
        for z in 0..size {
            let b_in = z as f32 / (size - 1) as f32;
            for y in 0..size {
                let g_in = y as f32 / (size - 1) as f32;
                for x in 0..size {
                    let r_in = x as f32 / (size - 1) as f32;

                    // Lifted shadows, warm golden midtones, slightly compressed highlights
                    let r_out = (r_in.powf(0.92) * 1.04 + 0.02).clamp(0.0, 1.0);
                    let g_out = (g_in.powf(0.96) * 1.01 + 0.02).clamp(0.0, 1.0);
                    let b_out = (b_in.powf(1.05) * 0.94 + 0.03).clamp(0.0, 1.0);

                    let idx = (z * size * size + y * size + x) * 3;
                    lut.data[idx] = r_out;
                    lut.data[idx + 1] = g_out;
                    lut.data[idx + 2] = b_out;
                }
            }
        }
        lut
    }

    /// Procedural Preset: Film Noir Silver-Gelatin Monochrome
    pub fn preset_film_noir() -> Self {
        let size = 17;
        let mut lut = Self::new(size, "Film Noir".to_string());
        for z in 0..size {
            let b_in = z as f32 / (size - 1) as f32;
            for y in 0..size {
                let g_in = y as f32 / (size - 1) as f32;
                for x in 0..size {
                    let r_in = x as f32 / (size - 1) as f32;

                    // High contrast S-curve black and white with silver sheen
                    let lum = 0.299 * r_in + 0.587 * g_in + 0.114 * b_in;
                    let noir = if lum < 0.5 {
                        (lum * 2.0).powf(1.6) * 0.5
                    } else {
                        1.0 - ((1.0 - lum) * 2.0).powf(1.6) * 0.5
                    };

                    let idx = (z * size * size + y * size + x) * 3;
                    lut.data[idx] = noir;
                    lut.data[idx + 1] = noir;
                    lut.data[idx + 2] = (noir * 1.02).clamp(0.0, 1.0); // Subtle cold silver tint
                }
            }
        }
        lut
    }
}

/// Applies 3D Look-Up Table to an RGBA pixel buffer with variable blend intensity.
pub fn apply_3d_lut(buffer: &mut [u8], lut: &Lut3D, intensity: f32) {
    if buffer.len() % 4 != 0 || !intensity.is_finite() || intensity <= 0.0 || !lut.has_valid_table()
    {
        return;
    }
    let intensity_clamped = intensity.clamp(0.0, 1.0);

    for chunk in buffer.chunks_exact_mut(4) {
        let orig_r = chunk[0] as f32;
        let orig_g = chunk[1] as f32;
        let orig_b = chunk[2] as f32;

        let norm_r = orig_r / 255.0;
        let norm_g = orig_g / 255.0;
        let norm_b = orig_b / 255.0;

        let (target_r, target_g, target_b) = lut.sample_trilinear(norm_r, norm_g, norm_b);

        let final_r = orig_r + intensity_clamped * (target_r * 255.0 - orig_r);
        let final_g = orig_g + intensity_clamped * (target_g * 255.0 - orig_g);
        let final_b = orig_b + intensity_clamped * (target_b * 255.0 - orig_b);

        chunk[0] = final_r.clamp(0.0, 255.0) as u8;
        chunk[1] = final_g.clamp(0.0, 255.0) as u8;
        chunk[2] = final_b.clamp(0.0, 255.0) as u8;
    }
}

/// Factory function to construct procedural film preset by identifier.
pub fn create_film_preset(name: &str) -> Option<Lut3D> {
    match name.to_lowercase().as_str() {
        "teal_orange" | "teal-orange" | "teal & orange" | "teal_and_orange" => {
            Some(Lut3D::preset_teal_orange())
        }
        "kodak_portra" | "kodak-portra" | "portra" | "kodak portra 400" => {
            Some(Lut3D::preset_kodak_portra())
        }
        "film_noir" | "film-noir" | "noir" | "film noir" => Some(Lut3D::preset_film_noir()),
        _ => None,
    }
}
