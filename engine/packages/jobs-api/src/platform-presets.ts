// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Platform size presets: the picture sizes each platform publishes, one entry per output. This list is the only
// definition: `seedPresets` writes each entry as a system preset (by name, updating an existing row), `GET /platform-presets/` serves it with each
// entry's `preset_id`, and a job can use that `preset_id` like any preset.
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { Database } from '@imageprep/db';

export const MB = 1024 * 1024;

const OWN_LIST = 'docs/reference/processing.md, Platform size presets';
const APPLE_ICONS =
  'Apple HIG, App icons: https://developer.apple.com/design/human-interface-guidelines/app-icons';
const APPLE_SCREENS =
  'Apple HIG, Layout, device screen sizes: https://developer.apple.com/design/human-interface-guidelines/layout';
const ANDROID_DENSITY =
  'Android, launcher icons are 48 dp at mdpi/hdpi/xhdpi/xxhdpi/xxxhdpi (1, 1.5, 2, 3, 4x): ' +
  'https://developer.android.com/training/multiscreen/screendensities';
const ANDROID_SPLASH =
  'Android, splash screen dimensions: https://developer.android.com/develop/ui/views/launch/splash-screen';
const YOUTUBE_BRANDING =
  'YouTube Help, Manage your channel branding: https://support.google.com/youtube/answer/10456525';
const TAILWIND =
  'Tailwind CSS default breakpoints, sm 640, md 768, lg 1024, xl 1280, 2xl 1536 px: ' +
  'https://tailwindcss.com/docs/responsive-design';
const WCAG_REFLOW =
  'WCAG 2.1, 1.4.10 Reflow: content must work 320 CSS px wide: ' +
  'https://www.w3.org/WAI/WCAG21/Understanding/reflow.html';
const FULL_HD =
  'StatCounter, desktop screen resolutions (1920x1080 the most common, 27.8% in October 2026): ' +
  'https://gs.statcounter.com/screen-resolution-stats/desktop/worldwide';
const WEB_MANIFEST = 'web.dev, web app manifest icons: https://web.dev/articles/add-manifest';

/** One entry, in the shape `GET /platform-presets/` serves (key order is part of the response). */
export interface PlatformPreset {
  name: string;
  category: string;
  platform: string;
  width: number;
  height: number | null;
  aspect_ratio: string | null;
  resize_mode: string;
  output_format: string;
  quality: number;
  circle_crop: boolean;
  max_file_bytes: number | null;
  notes: string;
  source: string;
}

export interface EntryOptions {
  source: string;
  aspect_ratio?: string | null;
  resize_mode?: string;
  output_format?: string;
  quality?: number;
  circle_crop?: boolean;
  max_file_bytes?: number | null;
  notes?: string;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Two decimals, trailing zeros and a bare point dropped. */
function trimmed(value: number): string {
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

/** `_ratio`: "16:9" when the reduced ratio is small, else the width per unit of height ("2.4:1"). */
export function ratio(width: number, height: number): string {
  const d = gcd(width, height);
  const w = width / d;
  const h = height / d;
  if (w <= 32 && h <= 32) return `${w}:${h}`;
  return `${trimmed(width / height)}:1`;
}

/** `_entry`: a width-only entry (no height) is `fit_down`, with no crop, circle or ratio label. */
export function entry(
  name: string,
  category: string,
  platform: string,
  width: number,
  height: number | null,
  options: EntryOptions,
): PlatformPreset {
  const resizeMode = options.resize_mode ?? 'fill';
  const circle = options.circle_crop ?? false;
  if (height === null && (resizeMode !== 'fit_down' || circle || options.aspect_ratio)) {
    throw new RangeError(
      `${name}: a width-only entry is fit_down (never enlarged), with no crop, circle or ratio`,
    );
  }
  return {
    name,
    category,
    platform,
    width,
    height,
    aspect_ratio: options.aspect_ratio || (height ? ratio(width, height) : null),
    resize_mode: resizeMode,
    output_format: options.output_format ?? 'png',
    quality: options.quality ?? 90,
    circle_crop: circle,
    max_file_bytes: options.max_file_bytes ?? null,
    notes: options.notes ?? '',
    source: options.source,
  };
}

const BREAKPOINTS: readonly [number, string][] = [
  [320, WCAG_REFLOW],
  [640, TAILWIND],
  [768, TAILWIND],
  [1024, TAILWIND],
  [1280, TAILWIND],
  [1536, TAILWIND],
  [1920, FULL_HD],
];

/** Keep names and aspect-ratio labels stable: the app and the E2E suite find entries by name. */
export const PLATFORM_PRESETS: readonly PlatformPreset[] = [
  // Profile photos (spec table)
  entry('LinkedIn Profile', 'profile', 'linkedin', 400, 400, {
    source: OWN_LIST,
    max_file_bytes: 8 * MB,
  }),
  entry('Twitter/X Profile', 'profile', 'twitter', 400, 400, {
    source: OWN_LIST,
    circle_crop: true,
    max_file_bytes: 2 * MB,
  }),
  entry('GitHub Profile', 'profile', 'github', 460, 460, { source: OWN_LIST }),
  entry('YouTube Profile', 'profile', 'youtube', 800, 800, { source: OWN_LIST }),
  entry('Facebook Profile', 'profile', 'facebook', 320, 320, {
    source: OWN_LIST,
    notes: 'Desktop display size',
  }),
  entry('Instagram Profile', 'profile', 'instagram', 320, 320, {
    source: OWN_LIST,
    circle_crop: true,
  }),
  entry('BlueSky Profile', 'profile', 'bluesky', 1000, 1000, {
    source: OWN_LIST,
    output_format: 'jpeg',
    max_file_bytes: 1 * MB,
    notes: 'JPEG, so the 1 MB limit can be met: a 1000 px PNG photo is larger',
  }),
  entry('Mastodon Profile', 'profile', 'mastodon', 400, 400, {
    source: OWN_LIST,
    max_file_bytes: 2 * MB,
    notes: 'Instance-configurable; 2 MB is the default',
  }),
  // Posts (not in the spec's tables; platform sizes kept from before)
  entry('Instagram Post', 'post', 'instagram', 1080, 1080, { source: 'Instagram' }),
  entry('Instagram Story', 'post', 'instagram', 1080, 1920, { source: 'Instagram' }),
  entry('Instagram Landscape', 'post', 'instagram', 1080, 566, {
    aspect_ratio: '1.91:1',
    source: 'Instagram',
  }),
  entry('Facebook Post', 'post', 'facebook', 1200, 630, {
    aspect_ratio: '1.91:1',
    source: 'Facebook',
  }),
  entry('Twitter Post', 'post', 'twitter', 1200, 675, { source: 'X' }),
  entry('LinkedIn Post', 'post', 'linkedin', 1200, 627, {
    aspect_ratio: '1.91:1',
    source: 'LinkedIn',
  }),
  entry('YouTube Thumbnail', 'post', 'youtube', 1280, 720, { source: 'YouTube' }),
  entry('TikTok Post', 'post', 'tiktok', 1080, 1920, { source: 'TikTok' }),
  entry('Pinterest Pin', 'post', 'pinterest', 1000, 1500, { source: 'Pinterest' }),
  // Banners and covers (spec table)
  entry('LinkedIn Cover (Personal)', 'banner', 'linkedin', 1584, 396, {
    aspect_ratio: '4:1',
    source: OWN_LIST,
    max_file_bytes: 8 * MB,
  }),
  entry('LinkedIn Cover (Company)', 'banner', 'linkedin', 1128, 191, {
    aspect_ratio: '5.9:1',
    source: OWN_LIST,
  }),
  entry('Twitter/X Header', 'banner', 'twitter', 1500, 500, {
    source: OWN_LIST,
    max_file_bytes: 5 * MB,
  }),
  entry('YouTube Banner', 'banner', 'youtube', 2048, 1152, {
    source: `${OWN_LIST}; safe area and limit: ${YOUTUBE_BRANDING} (read 2026-11-02)`,
    output_format: 'jpeg',
    max_file_bytes: 6 * MB,
    notes:
      "YouTube's minimum. Keep text and logos inside the centered 1235 x 338 safe area, all that every device " +
      'shows; YouTube recommends 2560 x 1440 for TV',
  }),
  entry('Facebook Cover', 'banner', 'facebook', 820, 312, {
    aspect_ratio: '2.63:1',
    source: OWN_LIST,
    notes: 'Desktop',
  }),
  entry('Facebook Cover (Mobile)', 'banner', 'facebook', 820, 462, { source: OWN_LIST }),
  entry('Reddit Profile Banner', 'banner', 'reddit', 1280, 384, {
    aspect_ratio: '10:3',
    source: OWN_LIST,
  }),
  entry('Reddit Subreddit Banner', 'banner', 'reddit', 4000, 192, {
    aspect_ratio: '20.8:1',
    source: OWN_LIST,
  }),
  entry('GitHub Social Preview', 'banner', 'github', 1280, 640, {
    source: OWN_LIST,
    notes: 'Per repository',
  }),
  // Web avatars (spec, Web Standard Sizes)
  entry('Web Profile Photo 400', 'avatar', 'web', 400, 400, { source: OWN_LIST }),
  entry('Web Avatar 200', 'avatar', 'web', 200, 200, {
    source: OWN_LIST,
    notes: 'Mid-resolution avatar',
  }),
  entry('Web Avatar 150', 'avatar', 'web', 150, 150, {
    source: OWN_LIST,
    notes: 'Thumbnail avatar',
  }),
  entry('Web Avatar 96', 'avatar', 'web', 96, 96, {
    source: OWN_LIST,
    notes: 'Small avatar, favicon',
  }),
  // Responsive web breakpoints (spec, Additional presets): width only, for srcset
  ...BREAKPOINTS.map(([width, source]) =>
    entry(`Responsive ${width}w`, 'responsive', 'web', width, null, {
      source,
      resize_mode: 'fit_down',
      output_format: 'webp',
      quality: 85,
      notes: `srcset ${width}w; the height follows the source's aspect ratio; a narrower source isn't enlarged`,
    }),
  ),
  // App icons (spec: "all iOS/Android required sizes")
  entry('iOS App Store Icon', 'app_icon', 'ios', 1024, 1024, {
    source: APPLE_ICONS,
    notes:
      'Use an opaque source: Apple rejects an App Store icon with transparency, and a transparent PNG keeps ' +
      'it here. Xcode 14+ builds every device size from it',
  }),
  entry('iPhone App Icon @3x', 'app_icon', 'ios', 180, 180, {
    source: APPLE_ICONS,
    notes: '60 pt',
  }),
  entry('iPhone App Icon @2x', 'app_icon', 'ios', 120, 120, {
    source: APPLE_ICONS,
    notes: '60 pt; Spotlight @3x',
  }),
  entry('iPad Pro App Icon', 'app_icon', 'ios', 167, 167, {
    source: APPLE_ICONS,
    notes: '83.5 pt @2x',
  }),
  entry('iPad App Icon', 'app_icon', 'ios', 152, 152, { source: APPLE_ICONS, notes: '76 pt @2x' }),
  entry('iOS Spotlight Icon @2x', 'app_icon', 'ios', 80, 80, {
    source: APPLE_ICONS,
    notes: '40 pt',
  }),
  entry('iOS Settings Icon @3x', 'app_icon', 'ios', 87, 87, {
    source: APPLE_ICONS,
    notes: '29 pt',
  }),
  entry('iOS Settings Icon @2x', 'app_icon', 'ios', 58, 58, {
    source: APPLE_ICONS,
    notes: '29 pt',
  }),
  entry('iOS Notification Icon @3x', 'app_icon', 'ios', 60, 60, {
    source: APPLE_ICONS,
    notes: '20 pt',
  }),
  entry('iOS Notification Icon @2x', 'app_icon', 'ios', 40, 40, {
    source: APPLE_ICONS,
    notes: '20 pt',
  }),
  entry('Google Play Icon', 'app_icon', 'android', 512, 512, {
    source:
      'Google Play icon design specifications: ' +
      'https://developer.android.com/distribute/google-play/resources/icon-design-specifications',
    notes: '32-bit PNG, at most 1024 KB, full square: Play applies the rounded mask and shadow',
  }),
  entry('Android Adaptive Icon Layer', 'app_icon', 'android', 432, 432, {
    source:
      'Android adaptive icons: https://developer.android.com/develop/ui/views/launch/icon_design_adaptive',
    notes: '108 dp at xxxhdpi; the centered 66 dp (264 px) is never masked',
  }),
  entry('Android Launcher Icon xxxhdpi', 'app_icon', 'android', 192, 192, {
    source: ANDROID_DENSITY,
  }),
  entry('Android Launcher Icon xxhdpi', 'app_icon', 'android', 144, 144, {
    source: ANDROID_DENSITY,
  }),
  entry('Android Launcher Icon xhdpi', 'app_icon', 'android', 96, 96, { source: ANDROID_DENSITY }),
  entry('Android Launcher Icon hdpi', 'app_icon', 'android', 72, 72, { source: ANDROID_DENSITY }),
  entry('Android Launcher Icon mdpi', 'app_icon', 'android', 48, 48, { source: ANDROID_DENSITY }),
  entry('Web App Icon 512', 'app_icon', 'web', 512, 512, { source: WEB_MANIFEST }),
  entry('Web App Icon 192', 'app_icon', 'web', 192, 192, { source: WEB_MANIFEST }),
  // Splash screens
  entry('Android Splash Icon', 'splash', 'android', 1152, 1152, {
    source: ANDROID_SPLASH,
    notes:
      '288 dp at xxxhdpi, without an icon background; keep the artwork inside the centered 192 dp circle. ' +
      'Android asks for a vector drawable; this is the raster size',
  }),
  entry('Android Splash Icon (with background)', 'splash', 'android', 960, 960, {
    source: ANDROID_SPLASH,
    notes:
      '240 dp at xxxhdpi, with an icon background; keep the artwork inside the centered 160 dp circle',
  }),
  entry('Android Splash Branding Image', 'splash', 'android', 800, 320, {
    source: ANDROID_SPLASH,
    notes: '200 x 80 dp at xxxhdpi',
  }),
  entry('iPhone 16 Pro Max Launch Image', 'splash', 'ios', 1320, 2868, {
    source: APPLE_SCREENS,
    notes:
      "Portrait, for a web app's apple-touch-startup-image; native apps use a launch storyboard",
  }),
  entry('iPhone 15 Pro Max Launch Image', 'splash', 'ios', 1290, 2796, {
    source: APPLE_SCREENS,
    notes: 'Portrait; also iPhone 15 Plus, 16 Plus, 14 Pro Max',
  }),
  entry('iPhone 16 Launch Image', 'splash', 'ios', 1179, 2556, {
    source: APPLE_SCREENS,
    notes: 'Portrait; also iPhone 15, 15 Pro, 14 Pro',
  }),
  entry('iPhone SE Launch Image', 'splash', 'ios', 750, 1334, {
    source: APPLE_SCREENS,
    notes: 'Portrait',
  }),
  entry('iPad Pro 12.9 Launch Image', 'splash', 'ios', 2048, 2732, {
    source: APPLE_SCREENS,
    notes: 'Portrait',
  }),
  entry('iPad Pro 11 Launch Image', 'splash', 'ios', 1668, 2388, {
    source: APPLE_SCREENS,
    notes: 'Portrait',
  }),
  // Open Graph and link previews
  entry('Open Graph Image', 'og', 'open_graph', 1200, 630, {
    aspect_ratio: '1.91:1',
    source: 'Meta, sharing images: https://developers.facebook.com/docs/sharing/webmasters/images/',
    notes: 'og:image; Facebook, LinkedIn, Slack and most sites read it',
  }),
  entry('X Large Summary Card', 'og', 'twitter', 1200, 600, {
    source:
      'X cards, summary_large_image: ' +
      'https://developer.x.com/en/docs/x-for-websites/cards/overview/summary-card-with-large-image',
    max_file_bytes: 5 * MB,
    notes: 'twitter:image; 2:1',
  }),
  // Blog platforms (spec: Medium, Hashnode, Substack, Dev.to)
  entry('Medium Featured Image', 'blog', 'medium', 1400, 788, {
    source:
      "Medium's guidance of at least 1400 px wide (no official height; 16:9 shown in its previews)",
    output_format: 'jpeg',
  }),
  entry('Hashnode Cover', 'blog', 'hashnode', 1600, 840, {
    source:
      'Hashnode, cover photo: https://support.hashnode.com/en/articles/6423236-adding-cover-photo-to-your-blog-post',
    output_format: 'jpeg',
  }),
  entry('Substack Post Image', 'blog', 'substack', 1456, 1048, {
    source: "Substack's help text (at least 1456 x 1048, 14:10), as quoted in its writers' guides",
    output_format: 'jpeg',
    notes: "Also the post's social preview and thumbnail",
  }),
  entry('Dev.to Cover', 'blog', 'devto', 1000, 420, {
    source: "DEV's editor hint for cover images (100:42)",
    output_format: 'jpeg',
  }),
];

export const CATEGORIES = [
  'profile',
  'banner',
  'post',
  'avatar',
  'responsive',
  'app_icon',
  'splash',
  'og',
  'blog',
] as const;

/** The width-only entries' names, which their outputs carry as `preset_label` (the platform bundle leaves them out). */
export const WIDTH_ONLY_NAMES: ReadonlySet<string> = new Set(
  PLATFORM_PRESETS.filter((e) => e.height === null).map((e) => e.name),
);
export const LOSSY_FORMATS = ['jpeg', 'webp', 'avif'] as const;

/** The system preset's values for an entry (everything else keeps the field's default). */
export function presetFields(e: PlatformPreset) {
  const sizeTarget = (LOSSY_FORMATS as readonly string[]).includes(e.output_format)
    ? e.max_file_bytes
    : null;
  return {
    category: e.category,
    platform: e.platform,
    target_width: e.width,
    target_height: e.height,
    resize_mode: e.resize_mode,
    output_format: e.output_format,
    quality: e.quality,
    circle_crop: e.circle_crop ? 1 : 0,
    optimize_file_size: sizeTarget !== null ? 1 : 0,
    optimize_target_bytes: sizeTarget,
  };
}

/**
 * One system preset per entry, created or updated by name, and the platform presets no
 * longer in the list deleted (system presets with a category; a job's `preset` is set to null, its options are
 * frozen). An organization's own preset is never touched, whatever its name. Returns (created, updated, deleted).
 * Run it inside the caller's transaction.
 */
export async function seedPlatformPresets(
  trx: Kysely<Database>,
  now: string,
  entries: readonly PlatformPreset[] = PLATFORM_PRESETS,
): Promise<{ created: number; updated: number; deleted: number }> {
  let created = 0;
  let updated = 0;
  for (const e of entries) {
    const fields = presetFields(e);
    // updates the first match by name (the seed never makes two)
    const found = await trx
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('name', '=', e.name)
      .where('is_system', '=', 1)
      .where('organization_id', 'is', null)
      .executeTakeFirst();
    if (found) {
      await trx
        .updateTable('processing_processingpreset')
        .set({ ...fields, updated_at: now })
        .where('id', '=', found.id)
        .execute();
      updated += 1;
    } else {
      await trx
        .insertInto('processing_processingpreset')
        .values({
          ...presetDefaults(now),
          id: randomUUID().replaceAll('-', ''),
          name: e.name,
          is_system: 1,
          organization_id: null,
          ...fields,
        })
        .execute();
      created += 1;
    }
  }
  const names = entries.map((e) => e.name);
  const gone = trx
    .selectFrom('processing_processingpreset')
    .select('id')
    .where('is_system', '=', 1)
    .where('organization_id', 'is', null)
    .where('category', '!=', '')
    .where('name', 'not in', names.length ? names : ['']);
  await trx
    .updateTable('processing_processingjob')
    .set({ preset_id: null })
    .where('preset_id', 'in', gone)
    .execute();
  const deleted = await trx
    .deleteFrom('processing_processingpreset')
    .where('id', 'in', gone)
    .executeTakeFirst();
  return { created, updated, deleted: Number(deleted.numDeletedRows) };
}

/**
 * A preset row's columns at their defaults, all but `id`, `name`, `is_system` and
 * `organization_id`.
 */
export function presetDefaults(now: string) {
  return {
    category: '',
    platform: '',
    target_width: null,
    target_height: null,
    output_format: 'jpeg',
    quality: 90,
    resize_mode: 'fit',
    resampling: 'lanczos',
    crop_mode: 'none',
    crop_aspect_ratio: '',
    auto_orient: 0,
    rotation_fixed: '',
    rotation_angle: null,
    rotation_expand: 1,
    rotation_fill_color: '[]',
    flip_horizontal: 0,
    flip_vertical: 0,
    deskew: 0,
    brightness: null,
    contrast_adjust: null,
    exposure_ev: null,
    gamma: null,
    shadows: null,
    highlights: null,
    auto_levels: 0,
    auto_contrast: 0,
    auto_white_balance: 0,
    histogram_equalization: 0,
    tone_curve_preset: '',
    saturation_adjust: null,
    vibrance: null,
    color_temperature: null,
    tint_adjust: null,
    color_profile: '',
    sharpen_amount: null,
    sharpen_radius: null,
    sharpen_threshold: null,
    clarity: null,
    denoise_method: '',
    denoise_strength: null,
    dehaze: 0,
    dehaze_strength: null,
    lens_ca_removal: 0,
    lens_ca_strength: null,
    lens_vignette_correction: 0,
    lens_vignette_strength: null,
    lens_distortion_correction: 0,
    lens_distortion_k1: null,
    lens_distortion_k2: null,
    purple_fringe_removal: 0,
    purple_fringe_strength: null,
    despeckle: 0,
    despeckle_strength: null,
    dust_scratch_removal: 0,
    dust_scratch_radius: null,
    dust_scratch_threshold: null,
    moire_removal: 0,
    moire_strength: null,
    descreen: 0,
    descreen_strength: null,
    auto_trim: 0,
    auto_trim_fuzz: null,
    remove_color_cast: 0,
    color_cast_target: 'auto',
    restore_faded: 0,
    restore_faded_strength: null,
    binarize: 0,
    binarize_method: 'otsu',
    binarize_block_size: null,
    invert_negative: 0,
    watermark_text: '',
    watermark_position: 'bottom_right',
    watermark_opacity: null,
    watermark_color: '#ffffff',
    border_width: null,
    border_color: '#000000',
    aspect_ratio_pad: '',
    aspect_ratio_pad_color: '#000000',
    circle_crop: 0,
    circle_crop_background: '',
    dpi: null,
    background_removal: 0,
    background_replacement: 0,
    background_color: '#ffffff',
    background_blur_radius: null,
    film_grain: 0,
    film_grain_intensity: null,
    film_grain_size: null,
    film_grain_color: 1,
    red_eye_removal: 0,
    deconvolution_sharpen: 0,
    deconvolution_sigma: null,
    deconvolution_method: 'wiener',
    content_dewarp: 0,
    content_dewarp_strength: null,
    optimize_file_size: 0,
    optimize_target_bytes: null,
    upscale_scale: null,
    quality_validation: 0,
    quality_min_ssim: 0.65,
    quality_min_psnr: 20.0,
    created_at: now,
    updated_at: now,
  };
}
