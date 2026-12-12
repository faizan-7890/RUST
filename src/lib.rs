mod convolutions;
mod filters;
pub mod history;
pub mod lens;
pub mod lut3d;
pub mod masks;
pub mod oklch;
pub mod simd;
mod transform;
mod utils;

use wasm_bindgen::prelude::*;
use wasm_bindgen::Clamped;

/// Checks whether WASM SIMD128 instructions are compiled and active.
#[wasm_bindgen]
pub fn is_simd_available() -> bool {
    simd::is_simd_supported()
}

/// Generates a 256-entry Lookup Table (LUT) from arbitrary control points
/// using Fritsch-Carlson Monotone Cubic Spline Interpolation.
#[wasm_bindgen]
pub fn generate_spline_lut(points: &[f32]) -> Vec<u8> {
    filters::generate_spline_lut(points)
}

#[inline]
fn checked_buffer_sizes(width: u32, height: u32) -> Option<(usize, usize)> {
    let mask_size = (width as usize).checked_mul(height as usize)?;
    let rgba_size = mask_size.checked_mul(4)?;
    Some((rgba_size, mask_size))
}

#[inline]
fn finite_or(val: f32, default: f32) -> f32 {
    if val.is_finite() {
        val
    } else {
        default
    }
}

#[wasm_bindgen]
pub struct ImageProcessor {
    width: u32,
    height: u32,
    base_pixels: Vec<u8>,
    current_pixels: Vec<u8>,
    scratch_pixels: Vec<u8>,
    mask_pixels: Vec<u8>,
    mask_enabled: bool,
    use_simd: bool,
    active_3d_lut: Option<lut3d::Lut3D>,
    lut_3d_intensity: f32,
    history: history::HistoryManager,
}

#[wasm_bindgen]
impl ImageProcessor {
    /// Constructs a new ImageProcessor instance and initializes panic hook.
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32) -> Self {
        utils::set_panic_hook();
        let (w, h, size, mask_size) = match checked_buffer_sizes(width, height) {
            Some((rgba, mask)) => (width, height, rgba, mask),
            None => (0, 0, 0, 0),
        };
        let simd_active = simd::is_simd_supported();
        Self {
            width: w,
            height: h,
            base_pixels: vec![0u8; size],
            current_pixels: vec![0u8; size],
            scratch_pixels: vec![0u8; size],
            mask_pixels: vec![0u8; mask_size],
            mask_enabled: false,
            use_simd: simd_active,
            active_3d_lut: None,
            lut_3d_intensity: 1.0,
            history: history::HistoryManager::new(12),
        }
    }

    /// Loads image bytes into the processor as the original baseline image.
    pub fn load_image(&mut self, data: Clamped<Vec<u8>>, width: u32, height: u32) {
        let Some((expected_rgba, expected_mask)) = checked_buffer_sizes(width, height) else {
            return;
        };
        if data.0.len() != expected_rgba {
            return;
        }
        self.width = width;
        self.height = height;
        self.base_pixels = data.0;
        self.current_pixels = self.base_pixels.clone();
        self.scratch_pixels.resize(expected_rgba, 0);
        self.mask_pixels = vec![0u8; expected_mask];
        self.mask_enabled = false;
        self.history.clear();
        self.history.push_snapshot(
            "Original Image".to_string(),
            self.width,
            self.height,
            &self.base_pixels,
            &self.current_pixels,
            &self.mask_pixels,
            self.mask_enabled,
        );
    }

    /// Toggles WASM SIMD128 acceleration mode on or off.
    pub fn set_simd_enabled(&mut self, enabled: bool) {
        self.use_simd = enabled && simd::is_simd_supported();
    }

    /// Returns whether SIMD128 acceleration is currently active.
    pub fn is_simd_enabled(&self) -> bool {
        self.use_simd
    }

    /// Returns direct pointer to the current pixels buffer for zero-copy JS access.
    pub fn pixel_ptr(&self) -> *const u8 {
        self.current_pixels.as_ptr()
    }

    /// Returns buffer length in bytes.
    pub fn pixel_len(&self) -> usize {
        self.current_pixels.len()
    }

    /// Returns current width.
    pub fn width(&self) -> u32 {
        self.width
    }

    /// Returns current height.
    pub fn height(&self) -> u32 {
        self.height
    }

    /// Resets the current pixels back to the original unmodified base image.
    pub fn reset_to_base(&mut self) {
        if self.current_pixels.len() == self.base_pixels.len() {
            self.current_pixels.copy_from_slice(&self.base_pixels);
        }
    }

    /// Commits current processed pixels as the new base image (for chaining actions).
    pub fn commit_as_base(&mut self) {
        if self.base_pixels.len() == self.current_pixels.len() {
            self.base_pixels.copy_from_slice(&self.current_pixels);
        }
    }

    /// Returns the processed pixels as a Uint8ClampedArray for HTML5 Canvas ImageData.
    pub fn get_pixels(&self) -> Clamped<Vec<u8>> {
        Clamped(self.current_pixels.clone())
    }

    /// Computes 4x256 RGB + Luminance channel histogram.
    pub fn get_histogram(&self) -> Vec<u32> {
        filters::compute_histogram(&self.current_pixels)
    }

    // --- Selective Adjustment Alpha Mask ---

    /// Returns direct pointer to the 8-bit alpha mask buffer.
    pub fn mask_ptr(&self) -> *const u8 {
        self.mask_pixels.as_ptr()
    }

    /// Returns mask buffer length in bytes (width * height).
    pub fn mask_len(&self) -> usize {
        self.mask_pixels.len()
    }

    /// Returns the mask buffer as a Uint8ClampedArray for visualization.
    pub fn get_mask(&self) -> Clamped<Vec<u8>> {
        Clamped(self.mask_pixels.clone())
    }

    /// Toggles selective mask compositing mode on or off.
    pub fn set_mask_enabled(&mut self, enabled: bool) {
        self.mask_enabled = enabled;
    }

    /// Returns whether selective mask compositing is currently active.
    pub fn is_mask_enabled(&self) -> bool {
        self.mask_enabled
    }

    /// Clears the 8-bit alpha mask buffer to 0.
    pub fn clear_mask(&mut self) {
        masks::clear_mask(&mut self.mask_pixels);
    }

    /// Fills the mask buffer with a constant value.
    pub fn fill_mask(&mut self, val: u8) {
        masks::fill_mask(&mut self.mask_pixels, val);
    }

    /// Inverts the mask buffer (255 - val).
    pub fn invert_mask(&mut self) {
        masks::invert_mask(&mut self.mask_pixels);
    }

    /// Exports the 8-bit alpha mask as an `"RMSK"` RLE-compressed byte buffer.
    pub fn export_mask_rle(&self) -> Vec<u8> {
        masks::compress_mask_rle(&self.mask_pixels)
    }

    /// Imports an `"RMSK"` RLE-compressed mask buffer matching current image dimensions.
    pub fn import_mask_rle(&mut self, data: &[u8]) -> bool {
        match masks::decompress_mask_rle(data, self.mask_pixels.len()) {
            Ok(decoded) => {
                self.mask_pixels = decoded;
                self.mask_enabled = self.mask_pixels.iter().any(|&v| v > 0);
                true
            }
            Err(_) => false,
        }
    }

    /// Draws a smooth interpolated brush stroke on the alpha mask between (x0, y0) and (x1, y1).
    pub fn draw_brush_stroke(
        &mut self,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        radius: f32,
        feather: f32,
        opacity: f32,
        erase: bool,
    ) {
        if !x0.is_finite()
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
        masks::draw_brush_line(
            &mut self.mask_pixels,
            self.width,
            self.height,
            x0,
            y0,
            x1,
            y1,
            radius,
            feather,
            opacity,
            erase,
        );
        self.mask_enabled = true;
    }

    // --- Tone Curves ---

    pub fn apply_tone_curves(
        &mut self,
        master_lut: &[u8],
        r_lut: &[u8],
        g_lut: &[u8],
        b_lut: &[u8],
    ) {
        filters::apply_tone_curves(&mut self.current_pixels, master_lut, r_lut, g_lut, b_lut);
    }

    // --- Filters ---

    pub fn grayscale(&mut self) {
        if self.use_simd {
            simd::simd_apply_grayscale(&mut self.current_pixels);
        } else {
            filters::apply_grayscale(&mut self.current_pixels);
        }
    }

    pub fn invert(&mut self) {
        if self.use_simd {
            simd::simd_apply_invert(&mut self.current_pixels);
        } else {
            filters::apply_invert(&mut self.current_pixels);
        }
    }

    pub fn sepia(&mut self) {
        filters::apply_sepia(&mut self.current_pixels);
    }

    pub fn brightness(&mut self, value: f32) {
        if !value.is_finite() {
            return;
        }
        if self.use_simd {
            simd::simd_apply_brightness(&mut self.current_pixels, value);
        } else {
            filters::apply_brightness(&mut self.current_pixels, value);
        }
    }

    pub fn contrast(&mut self, contrast: f32) {
        if !contrast.is_finite() {
            return;
        }
        filters::apply_contrast(&mut self.current_pixels, contrast);
    }

    pub fn saturation(&mut self, saturation: f32) {
        if !saturation.is_finite() {
            return;
        }
        filters::apply_saturation(&mut self.current_pixels, saturation);
    }

    pub fn hue_rotate(&mut self, angle_deg: f32) {
        if !angle_deg.is_finite() {
            return;
        }
        filters::apply_hue_rotate(&mut self.current_pixels, angle_deg);
    }

    pub fn gamma(&mut self, gamma: f32) {
        if !gamma.is_finite() {
            return;
        }
        filters::apply_gamma(&mut self.current_pixels, gamma);
    }

    pub fn threshold(&mut self, threshold: u8) {
        filters::apply_threshold(&mut self.current_pixels, threshold);
    }

    pub fn posterize(&mut self, levels: u8) {
        filters::apply_posterize(&mut self.current_pixels, levels);
    }

    pub fn solarize(&mut self, threshold: u8) {
        filters::apply_solarize(&mut self.current_pixels, threshold);
    }

    pub fn vignette(&mut self, radius: f32, intensity: f32) {
        if !radius.is_finite() || !intensity.is_finite() {
            return;
        }
        filters::apply_vignette(
            &mut self.current_pixels,
            self.width,
            self.height,
            radius,
            intensity,
        );
    }

    // --- Spatial Convolutions & Edge Preserving Filters ---

    pub fn gaussian_blur(&mut self, sigma: f32) {
        if !sigma.is_finite() {
            return;
        }
        convolutions::apply_gaussian_blur(&mut self.current_pixels, self.width, self.height, sigma);
    }

    pub fn sharpen(&mut self, intensity: f32) {
        if !intensity.is_finite() {
            return;
        }
        let len = self.current_pixels.len();
        self.scratch_pixels.resize(len, 0);
        convolutions::apply_sharpen(
            &self.current_pixels,
            &mut self.scratch_pixels,
            self.width,
            self.height,
            intensity,
        );
        self.current_pixels.copy_from_slice(&self.scratch_pixels);
    }

    pub fn unsharp_mask(&mut self, sigma: f32, amount: f32, threshold: u8) {
        if !sigma.is_finite() || !amount.is_finite() {
            return;
        }
        if self.use_simd {
            if amount <= 0.01 || sigma <= 0.1 {
                return;
            }
            let len = self.current_pixels.len();
            self.scratch_pixels.resize(len, 0);
            self.scratch_pixels.copy_from_slice(&self.current_pixels);
            convolutions::apply_gaussian_blur(
                &mut self.scratch_pixels,
                self.width,
                self.height,
                sigma,
            );
            simd::simd_unsharp_mask(
                &mut self.current_pixels,
                &self.scratch_pixels,
                amount,
                threshold,
            );
        } else {
            convolutions::apply_unsharp_mask(
                &mut self.current_pixels,
                self.width,
                self.height,
                sigma,
                amount,
                threshold,
            );
        }
    }

    pub fn bilateral_filter(&mut self, spatial_sigma: f32, range_sigma: f32) {
        if !spatial_sigma.is_finite() || !range_sigma.is_finite() {
            return;
        }
        convolutions::apply_bilateral_filter(
            &mut self.current_pixels,
            self.width,
            self.height,
            spatial_sigma,
            range_sigma,
        );
    }

    pub fn emboss(&mut self) {
        let len = self.current_pixels.len();
        self.scratch_pixels.resize(len, 0);
        convolutions::apply_emboss(
            &self.current_pixels,
            &mut self.scratch_pixels,
            self.width,
            self.height,
        );
        self.current_pixels.copy_from_slice(&self.scratch_pixels);
    }

    pub fn sobel_edges(&mut self) {
        let len = self.current_pixels.len();
        self.scratch_pixels.resize(len, 0);
        convolutions::apply_sobel(
            &self.current_pixels,
            &mut self.scratch_pixels,
            self.width,
            self.height,
        );
        self.current_pixels.copy_from_slice(&self.scratch_pixels);
    }

    // --- Geometric Transforms ---

    pub fn flip_horizontal(&mut self) {
        transform::flip_horizontal(&mut self.current_pixels, self.width, self.height);
        transform::flip_horizontal(&mut self.base_pixels, self.width, self.height);
        transform::flip_horizontal_mask(&mut self.mask_pixels, self.width, self.height);
    }

    pub fn flip_vertical(&mut self) {
        transform::flip_vertical(&mut self.current_pixels, self.width, self.height);
        transform::flip_vertical(&mut self.base_pixels, self.width, self.height);
        transform::flip_vertical_mask(&mut self.mask_pixels, self.width, self.height);
    }

    pub fn rotate_90(&mut self) {
        let Some((rgba_size, mask_size)) = checked_buffer_sizes(self.width, self.height) else {
            return;
        };
        if self.current_pixels.len() < rgba_size
            || self.base_pixels.len() < rgba_size
            || self.mask_pixels.len() < mask_size
        {
            return;
        }

        let mut new_curr = vec![0u8; rgba_size];
        let mut new_base = vec![0u8; rgba_size];
        let mut new_mask = vec![0u8; mask_size];

        transform::rotate_90_cw(&self.current_pixels, &mut new_curr, self.width, self.height);
        transform::rotate_90_cw(&self.base_pixels, &mut new_base, self.width, self.height);
        transform::rotate_90_cw_mask(&self.mask_pixels, &mut new_mask, self.width, self.height);

        self.current_pixels = new_curr;
        self.base_pixels = new_base;
        self.mask_pixels = new_mask;
        self.scratch_pixels.resize(rgba_size, 0);
        std::mem::swap(&mut self.width, &mut self.height);
    }

    pub fn rotate_180(&mut self) {
        transform::rotate_180(&mut self.current_pixels);
        transform::rotate_180(&mut self.base_pixels);
        transform::rotate_180_mask(&mut self.mask_pixels);
    }

    pub fn rotate_270(&mut self) {
        let Some((rgba_size, mask_size)) = checked_buffer_sizes(self.width, self.height) else {
            return;
        };
        if self.current_pixels.len() < rgba_size
            || self.base_pixels.len() < rgba_size
            || self.mask_pixels.len() < mask_size
        {
            return;
        }

        let mut new_curr = vec![0u8; rgba_size];
        let mut new_base = vec![0u8; rgba_size];
        let mut new_mask = vec![0u8; mask_size];

        transform::rotate_270_cw(&self.current_pixels, &mut new_curr, self.width, self.height);
        transform::rotate_270_cw(&self.base_pixels, &mut new_base, self.width, self.height);
        transform::rotate_270_cw_mask(&self.mask_pixels, &mut new_mask, self.width, self.height);

        self.current_pixels = new_curr;
        self.base_pixels = new_base;
        self.mask_pixels = new_mask;
        self.scratch_pixels.resize(rgba_size, 0);
        std::mem::swap(&mut self.width, &mut self.height);
    }

    // --- 3D LUT Color Grading Engine ---

    /// Parses and loads an Adobe / DaVinci Resolve .cube file into the processor.
    pub fn load_3d_lut_cube(&mut self, content: &str) -> bool {
        match lut3d::Lut3D::parse_cube(content) {
            Ok(lut) => {
                self.active_3d_lut = Some(lut);
                true
            }
            Err(_) => false,
        }
    }

    /// Sets a procedural film preset ("teal_orange", "kodak_portra", "film_noir").
    pub fn set_3d_lut_preset(&mut self, preset_name: &str) -> bool {
        if preset_name.is_empty() || preset_name == "none" {
            self.active_3d_lut = None;
            return true;
        }
        if let Some(lut) = lut3d::create_film_preset(preset_name) {
            self.active_3d_lut = Some(lut);
            true
        } else {
            false
        }
    }

    /// Sets the 3D LUT blend intensity factor [0.0, 1.0].
    pub fn set_3d_lut_intensity(&mut self, intensity: f32) {
        if intensity.is_finite() {
            self.lut_3d_intensity = intensity.clamp(0.0, 1.0);
        }
    }

    /// Clears the active 3D LUT.
    pub fn clear_3d_lut(&mut self) {
        self.active_3d_lut = None;
    }

    /// Returns whether a 3D LUT is currently loaded.
    pub fn has_3d_lut(&self) -> bool {
        self.active_3d_lut.is_some()
    }

    /// Applies the active 3D LUT to the current pixel buffer.
    pub fn apply_active_3d_lut(&mut self, intensity: f32) {
        if !intensity.is_finite() {
            return;
        }
        if let Some(ref lut) = self.active_3d_lut {
            lut3d::apply_3d_lut(&mut self.current_pixels, lut, intensity);
        }
    }

    // --- Lens Optics & Chromatic Dispersion Engine ---

    /// Applies radial barrel (k1 < 0) or pincushion (k1 > 0) distortion.
    pub fn lens_distortion(&mut self, k1: f32, k2: f32) {
        if !k1.is_finite() || !k2.is_finite() {
            return;
        }
        lens::apply_lens_optics_in_place(
            &mut self.current_pixels,
            self.width,
            self.height,
            k1,
            k2,
            0.0,
            0.0,
        );
    }

    /// Applies lateral chromatic aberration with wavelength dispersion and prism angle offset.
    pub fn chromatic_aberration(&mut self, amount: f32, angle_deg: f32) {
        if !amount.is_finite() || !angle_deg.is_finite() {
            return;
        }
        lens::apply_lens_optics_in_place(
            &mut self.current_pixels,
            self.width,
            self.height,
            0.0,
            0.0,
            amount,
            angle_deg,
        );
    }

    /// Applies combined Brown-Conrady radial lens distortion and chromatic aberration in a single pass.
    pub fn lens_optics(&mut self, k1: f32, k2: f32, ca_amount: f32, ca_angle_deg: f32) {
        if !k1.is_finite() || !k2.is_finite() || !ca_amount.is_finite() || !ca_angle_deg.is_finite()
        {
            return;
        }
        lens::apply_lens_optics_in_place(
            &mut self.current_pixels,
            self.width,
            self.height,
            k1,
            k2,
            ca_amount,
            ca_angle_deg,
        );
    }

    // --- In-Wasm Undo / Redo History Engine ---

    /// Records a snapshot of the current state into the circular history ring buffer.
    pub fn push_history(&mut self, label: &str) {
        self.history.push_snapshot(
            label.to_string(),
            self.width,
            self.height,
            &self.base_pixels,
            &self.current_pixels,
            &self.mask_pixels,
            self.mask_enabled,
        );
    }

    /// Reverts to the previous snapshot in the history ring buffer.
    /// Returns true if an undo step was successfully restored.
    pub fn undo(&mut self) -> bool {
        if let Some(entry) = self.history.undo().cloned() {
            self.width = entry.width;
            self.height = entry.height;
            self.base_pixels = entry.base_pixels;
            self.current_pixels = entry.current_pixels;
            self.scratch_pixels.resize(self.current_pixels.len(), 0);
            self.mask_pixels = entry.mask_pixels;
            self.mask_enabled = entry.mask_enabled;
            true
        } else {
            false
        }
    }

    /// Advances to the next snapshot in the history ring buffer.
    /// Returns true if a redo step was successfully restored.
    pub fn redo(&mut self) -> bool {
        if let Some(entry) = self.history.redo().cloned() {
            self.width = entry.width;
            self.height = entry.height;
            self.base_pixels = entry.base_pixels;
            self.current_pixels = entry.current_pixels;
            self.scratch_pixels.resize(self.current_pixels.len(), 0);
            self.mask_pixels = entry.mask_pixels;
            self.mask_enabled = entry.mask_enabled;
            true
        } else {
            false
        }
    }

    /// Jumps directly to the snapshot at `index`. Returns true if successful.
    pub fn jump_to_history(&mut self, index: usize) -> bool {
        if let Some(entry) = self.history.jump_to(index).cloned() {
            self.width = entry.width;
            self.height = entry.height;
            self.base_pixels = entry.base_pixels;
            self.current_pixels = entry.current_pixels;
            self.scratch_pixels.resize(self.current_pixels.len(), 0);
            self.mask_pixels = entry.mask_pixels;
            self.mask_enabled = entry.mask_enabled;
            true
        } else {
            false
        }
    }

    /// Returns true if an undo action is currently available.
    pub fn can_undo(&self) -> bool {
        self.history.can_undo()
    }

    /// Returns true if a redo action is currently available.
    pub fn can_redo(&self) -> bool {
        self.history.can_redo()
    }

    /// Returns the total number of history snapshots available.
    pub fn history_count(&self) -> usize {
        self.history.count()
    }

    /// Returns the active history cursor index.
    pub fn history_cursor(&self) -> usize {
        self.history.cursor()
    }

    /// Returns the human-readable label of the snapshot at `index`.
    pub fn history_label(&self, index: usize) -> String {
        self.history.label_at(index).unwrap_or("").to_string()
    }

    /// Returns a compact JSON string of all history steps for UI rendering.
    pub fn history_json(&self) -> String {
        self.history.to_json_summary()
    }

    /// Commits the current processed pixels as base and records a history snapshot.
    pub fn commit_as_base_with_label(&mut self, label: &str) {
        if self.base_pixels.len() == self.current_pixels.len() {
            self.base_pixels.copy_from_slice(&self.current_pixels);
            self.push_history(label);
        }
    }

    /// Unified high-speed filter pipeline: resets to base image and applies
    /// interactive parameters, tone curve LUTs, and optional SIMD acceleration.
    pub fn apply_pipeline(
        &mut self,
        brightness: f32,
        contrast: f32,
        saturation: f32,
        hue_deg: f32,
        gamma: f32,
        blur_sigma: f32,
        sharpen_val: f32,
        unsharp_amount: f32,
        unsharp_radius: f32,
        bilateral_spatial: f32,
        bilateral_range: f32,
        sepia_active: bool,
        invert_active: bool,
        grayscale_active: bool,
        vignette_intensity: f32,
        master_lut: &[u8],
        r_lut: &[u8],
        g_lut: &[u8],
        b_lut: &[u8],
        lens_k1: f32,
        ca_amount: f32,
        ca_angle_deg: f32,
    ) {
        let brightness = finite_or(brightness, 0.0);
        let contrast = finite_or(contrast, 0.0);
        let saturation = finite_or(saturation, 1.0);
        let hue_deg = finite_or(hue_deg, 0.0);
        let gamma = finite_or(gamma, 1.0);
        let blur_sigma = finite_or(blur_sigma, 0.0);
        let sharpen_val = finite_or(sharpen_val, 0.0);
        let unsharp_amount = finite_or(unsharp_amount, 0.0);
        let unsharp_radius = finite_or(unsharp_radius, 0.0);
        let bilateral_spatial = finite_or(bilateral_spatial, 0.0);
        let bilateral_range = finite_or(bilateral_range, 0.0);
        let vignette_intensity = finite_or(vignette_intensity, 0.0);
        let lens_k1 = finite_or(lens_k1, 0.0);
        let ca_amount = finite_or(ca_amount, 0.0);
        let ca_angle_deg = finite_or(ca_angle_deg, 0.0);

        self.reset_to_base();

        // 1. Monotone Cubic Spline Tone Curves
        if master_lut.len() == 256 && r_lut.len() == 256 && g_lut.len() == 256 && b_lut.len() == 256
        {
            filters::apply_tone_curves(&mut self.current_pixels, master_lut, r_lut, g_lut, b_lut);
        }

        // 2. Pointwise Tone & Color Adjustments (SIMD-accelerated when active)
        if brightness.abs() > 0.1 {
            if self.use_simd {
                simd::simd_apply_brightness(&mut self.current_pixels, brightness);
            } else {
                filters::apply_brightness(&mut self.current_pixels, brightness);
            }
        }
        if contrast.abs() > 0.1 {
            filters::apply_contrast(&mut self.current_pixels, contrast);
        }
        if (saturation - 1.0).abs() > 0.01 {
            filters::apply_saturation(&mut self.current_pixels, saturation);
        }
        if hue_deg.abs() > 0.5 {
            filters::apply_hue_rotate(&mut self.current_pixels, hue_deg);
        }
        if (gamma - 1.0).abs() > 0.01 {
            filters::apply_gamma(&mut self.current_pixels, gamma);
        }
        if sepia_active {
            filters::apply_sepia(&mut self.current_pixels);
        }
        if invert_active {
            if self.use_simd {
                simd::simd_apply_invert(&mut self.current_pixels);
            } else {
                filters::apply_invert(&mut self.current_pixels);
            }
        }
        if grayscale_active {
            if self.use_simd {
                simd::simd_apply_grayscale(&mut self.current_pixels);
            } else {
                filters::apply_grayscale(&mut self.current_pixels);
            }
        }
        if vignette_intensity > 0.01 {
            filters::apply_vignette(
                &mut self.current_pixels,
                self.width,
                self.height,
                1.2,
                vignette_intensity,
            );
        }

        // 2b. Cinematic 3D Look-Up Table (LUT)
        if let Some(ref lut) = self.active_3d_lut {
            if self.lut_3d_intensity.is_finite() && self.lut_3d_intensity > 0.001 {
                lut3d::apply_3d_lut(&mut self.current_pixels, lut, self.lut_3d_intensity);
            }
        }

        // 3. Edge-Preserving Denoising & Spatial Convolutions
        if bilateral_spatial > 0.1 && bilateral_range > 0.1 {
            convolutions::apply_bilateral_filter(
                &mut self.current_pixels,
                self.width,
                self.height,
                bilateral_spatial,
                bilateral_range,
            );
        }
        if blur_sigma > 0.1 {
            convolutions::apply_gaussian_blur(
                &mut self.current_pixels,
                self.width,
                self.height,
                blur_sigma,
            );
        }
        if sharpen_val > 0.05 {
            let len = self.current_pixels.len();
            self.scratch_pixels.resize(len, 0);
            convolutions::apply_sharpen(
                &self.current_pixels,
                &mut self.scratch_pixels,
                self.width,
                self.height,
                sharpen_val,
            );
            self.current_pixels.copy_from_slice(&self.scratch_pixels);
        }
        if unsharp_amount > 0.05 && unsharp_radius > 0.1 {
            if self.use_simd {
                let len = self.current_pixels.len();
                self.scratch_pixels.resize(len, 0);
                self.scratch_pixels.copy_from_slice(&self.current_pixels);
                convolutions::apply_gaussian_blur(
                    &mut self.scratch_pixels,
                    self.width,
                    self.height,
                    unsharp_radius,
                );
                simd::simd_unsharp_mask(
                    &mut self.current_pixels,
                    &self.scratch_pixels,
                    unsharp_amount,
                    2,
                );
            } else {
                convolutions::apply_unsharp_mask(
                    &mut self.current_pixels,
                    self.width,
                    self.height,
                    unsharp_radius,
                    unsharp_amount,
                    2,
                );
            }
        }

        // 3b. Lens Optics & Chromatic Aberration
        if lens_k1.abs() > 0.0001 || ca_amount.abs() > 0.0001 {
            lens::apply_lens_optics_in_place(
                &mut self.current_pixels,
                self.width,
                self.height,
                lens_k1,
                0.0,
                ca_amount,
                ca_angle_deg,
            );
        }

        // 4. Selective Mask Alpha Blending (if active)
        if self.mask_enabled {
            if self.use_simd {
                simd::simd_mask_composite(
                    &mut self.current_pixels,
                    &self.base_pixels,
                    &self.mask_pixels,
                );
            } else {
                masks::composite_with_mask(
                    &mut self.current_pixels,
                    &self.base_pixels,
                    &self.mask_pixels,
                );
            }
        }
    }

    /// Apply OKLCH perceptual color space adjustments.
    ///
    /// Operates in-place on the current rendered pixels using the full
    /// sRGB → Linear → OKLab → OKLCH pipeline, then converts back.
    ///
    /// # Parameters
    /// - `lightness_shift`    — additive lightness delta [−1.0, +1.0]; 0 = no change
    /// - `chroma_scale`       — multiplicative chroma scale [0.0, 3.0]; 1.0 = no change
    /// - `hue_rotation_deg`   — global hue rotation in degrees [−180, +180]; 0 = no change
    /// - `sel_hue_center_deg` — center hue of selective band [0, 360)
    /// - `sel_hue_range_deg`  — full angular width of selective band [0, 90]
    /// - `sel_chroma_boost`   — chroma multiplier for pixels in the selective band
    #[wasm_bindgen]
    pub fn apply_oklch_adjustments(
        &mut self,
        lightness_shift: f32,
        chroma_scale: f32,
        hue_rotation_deg: f32,
        sel_hue_center_deg: f32,
        sel_hue_range_deg: f32,
        sel_chroma_boost: f32,
    ) {
        if !lightness_shift.is_finite()
            || !chroma_scale.is_finite()
            || !hue_rotation_deg.is_finite()
            || !sel_hue_center_deg.is_finite()
            || !sel_hue_range_deg.is_finite()
            || !sel_chroma_boost.is_finite()
        {
            return;
        }
        oklch::apply_oklch_adjustments(
            &mut self.current_pixels,
            lightness_shift,
            chroma_scale,
            hue_rotation_deg,
            sel_hue_center_deg,
            sel_hue_range_deg,
            sel_chroma_boost,
        );
    }
}
