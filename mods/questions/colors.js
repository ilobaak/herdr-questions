// Herdr supplies sRGB colors and translucent overlays as #rrggbb[aa].
function rgb(hex) {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

function hex(channels) {
  return "#" + channels.map(c => Math.round(c).toString(16).padStart(2, "0")).join("");
}

function over(color, background) {
  if (color.length === 7) return color;
  const alpha = parseInt(color.slice(7), 16) / 255;
  const base = rgb(background);
  return hex(rgb(color).map((c, i) => c * alpha + base[i] * (1 - alpha)));
}

function luminance(color) {
  const [r, g, b] = rgb(color).map(c => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// Keep readable colors. Otherwise find the nearest lighter or darker tint
// along the same hue, up to the contrast available on this background.
export function readable(color, background, target = 5) {
  const ink = over(color, background);
  if (contrast(ink, background) >= target) return ink;
  const light = contrast("#ffffff", background) > contrast("#000000", background);
  const end = light ? 1 : 0;
  const channels = rgb(ink);
  const min = Math.min(...channels), max = Math.max(...channels);
  const middle = (max + min) / 510;
  const span = Math.min(max + min, 510 - max - min);
  const hue = channels.map(c => span ? (2 * c - max - min) / span : 0);
  let low = 0, high = 1, result = light ? "#ffffff" : "#000000";
  for (let n = 0; n < 10; n++) {
    const fraction = (low + high) / 2;
    const level = middle + (end - middle) * fraction;
    const radius = Math.min(level, 1 - level);
    const candidate = hex(hue.map(h => 255 * (level + h * radius)));
    if (contrast(candidate, background) >= target) {
      result = candidate;
      high = fraction;
    } else low = fraction;
  }
  return result;
}

function tones(t, surface) {
  const foreground = readable(t.foreground, surface, 6);
  const muted = readable(t.muted, surface);
  const accent = readable(t.accent, surface, 6);
  const hover = over(t.hover, surface);
  const safeHover = [foreground, muted, accent].every(c => contrast(c, hover) >= 4.5);
  return { surface, foreground, muted, accent, hover: safeHover ? hover : surface };
}

let previousKey, previous;
export function panelTheme(t) {
  const key = JSON.stringify(t);
  if (key === previousKey) return previous;
  const surface = over(t.surface, t.background);
  const base = tones(t, surface);
  previous = {
    ...t, ...base,
    blocked: readable(t.blocked, surface),
    done: readable(t.done, surface),
    accent_foreground: readable(t.accent_foreground, base.accent, 6),
    bar: tones(t, over(t.chrome, surface)),
    field: tones(t, over(t.input, surface)),
    choice: tones(t, over(t.selected, surface)),
  };
  previousKey = key;
  return previous;
}
