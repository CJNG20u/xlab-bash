import assert from 'node:assert/strict';
import test from 'node:test';
import { APP_ACCENT_THEMES, getAppAccentTheme } from '../src/lib/appThemes.ts';
import { DEFAULT_SETTINGS } from '../src/lib/defaultLayout.ts';

function luminance(hex: string): number {
  const channels = [1, 3, 5].map(index => {
    const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

test('all accent buttons meet normal text contrast in default and hover states', () => {
  for (const theme of APP_ACCENT_THEMES) {
    for (const color of [theme.accent, theme.accentHover]) {
      const foreground = luminance(theme.accentFg);
      const background = luminance(color);
      const contrast = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
      assert(contrast >= 4.5, `${theme.name} button on ${color} has ${contrast.toFixed(2)}:1 contrast`);
    }
  }
});

test('the new default and previously saved accent IDs remain available', () => {
  assert.equal(DEFAULT_SETTINGS.accentTheme, 'violet');
  for (const id of ['spotify-green', 'apple-music-red', 'tidal-blue', 'cobalt-blue']) {
    assert.equal(getAppAccentTheme(id).id, id);
  }
});
