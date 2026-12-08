export const HEX_PATTERN = /^#[0-9a-f]{6}$/i;
export const MAX_THEME_NAME = 40;
export const MAX_THEMES = 64;

export const EDITOR_LIMITS = Object.freeze({
  size: Object.freeze({ min: 12, max: 28, step: 1 }),
  lineHeight: Object.freeze({ min: 1.3, max: 2.2, step: 0.1 }),
  width: Object.freeze({ min: 480, max: 1080, step: 1 }),
});

export const EDITORIAL = Object.freeze({
  id: 'editorial',
  name: 'Editorial',
  light: Object.freeze({
    canvas: '#f7f6f2', chrome: '#efede7', paper: '#ffffff', ink: '#302f2b',
    secondary: '#66645c', accent: '#486857', line: '#d8d6cf',
  }),
  dark: Object.freeze({
    canvas: '#202123', chrome: '#18191b', paper: '#282a2d', ink: '#e6e5e2',
    secondary: '#b2b2b3', accent: '#a0b8dc', line: '#3e4044',
  }),
  editor: Object.freeze({ font: 'system', size: 16, lineHeight: 1.7, width: 760, density: 'normal' }),
});

const paletteLabels = {
  canvas: '배경', chrome: '사이드바', paper: '편집 표면', ink: '본문 텍스트',
  secondary: '보조 텍스트', accent: '강조색', line: '구분선',
};

function rgb(hex) {
  return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
}

function luminance(hex) {
  const [red, green, blue] = rgb(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first, second) {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function mix(first, second, weight) {
  const to = rgb(second);
  return '#' + rgb(first).map((value, index) =>
    Math.round(value + (to[index] - value) * weight).toString(16).padStart(2, '0')).join('');
}

function isHex(value) {
  return typeof value === 'string' && HEX_PATTERN.test(value);
}

export function resolvePalette(palette, fallback = EDITORIAL.light) {
  const { canvas, chrome, paper, ink, secondary, accent, line } = Object.fromEntries(
    Object.keys(paletteLabels).map((key) => [key, isHex(palette[key]) ? palette[key] : fallback[key]]),
  );
  const accentInk = contrast(accent, '#000000') >= contrast(accent, '#ffffff') ? '#000000' : '#ffffff';
  const accentShade = accentInk === '#ffffff' ? '#000000' : '#ffffff';
  const quietHover = mix(chrome, ink, 0.06);
  const disabledSurface = mix(chrome, ink, 0.05);
  const selection = mix(chrome, accent, 0.17);
  const controlLine = [0.45, 0.6, 0.75, 0.9, 1].map((weight) => mix(paper, ink, weight))
    .find((color) => [canvas, chrome, paper, quietHover].every((surface) => contrast(color, surface) >= 3)) ?? ink;
  const error = ['#8f352a', '#ffac9d', ink].find((color) =>
    [canvas, chrome, paper].every((surface) => contrast(color, surface) >= 4.5)) ?? ink;
  return {
    '--canvas': canvas,
    '--chrome': chrome,
    '--paper': paper,
    '--ink': ink,
    '--secondary-ink': secondary,
    '--accent': accent,
    '--line': line,
    '--accent-hover': mix(accent, accentShade, 0.12),
    '--accent-pressed': mix(accent, accentShade, 0.23),
    '--accent-ink': accentInk,
    '--quiet-hover': quietHover,
    '--disabled-surface': disabledSurface,
    '--selection': selection,
    '--control-line': controlLine,
    '--error': error,
  };
}

export function hasKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function validNumber(value, { min, max, step }) {
  if (!Number.isFinite(value) || value < min || value > max) return false;
  const units = value / step;
  return Math.abs(units - Math.round(units)) < 1e-8;
}

export function themeIssues(theme) {
  if (!hasKeys(theme, ['id', 'name', 'light', 'dark', 'editor'])) {
    return ['테마 형식을 확인해 주세요.'];
  }

  const issues = [];
  if (typeof theme.id !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(theme.id)) {
    issues.push('테마 ID 형식을 확인해 주세요.');
  }
  if (typeof theme.name !== 'string' || theme.name.length > 2 * MAX_THEME_NAME ||
      !theme.name.trim() || [...theme.name.trim()].length > MAX_THEME_NAME ||
      /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(theme.name)) {
    issues.push('테마 이름을 1~40자로 입력해 주세요.');
  }
  const { editor } = theme;
  if (!hasKeys(editor, ['font', 'size', 'lineHeight', 'width', 'density']) ||
      !['system', 'serif', 'mono'].includes(editor.font) || !['normal', 'compact'].includes(editor.density) ||
      !Object.entries(EDITOR_LIMITS).every(([key, limits]) => validNumber(editor[key], limits))) {
    issues.push('편집기 설정을 확인해 주세요. 글자 크기는 12~28px, 줄간격은 1.3~2.2배, 본문 너비는 480~1080px로 설정할 수 있어요.');
  }

  for (const [mode, title] of [['light', '라이트'], ['dark', '다크']]) {
    const palette = theme[mode];
    if (!hasKeys(palette, Object.keys(paletteLabels))) {
      issues.push(title + ' 팔레트의 색상 항목을 확인해 주세요.');
      continue;
    }
    const malformed = Object.keys(paletteLabels).filter((key) => !isHex(palette[key]));
    if (malformed.length) {
      const labels = malformed.map((key) => paletteLabels[key]).join(', ');
      issues.push(title + '의 ' + labels + '에 #RRGGBB 색상을 입력해 주세요.');
      continue;
    }
    const tokens = resolvePalette(palette);
    const surfaces = [
      ['배경', palette.canvas], ['사이드바', palette.chrome], ['편집 표면', palette.paper],
    ];
    for (const [foreground, label, backgrounds] of [
      [palette.ink, '본문 텍스트', [...surfaces, ['선택 배경', tokens['--selection']], ['마우스 오버 배경', tokens['--quiet-hover']]]],
      [palette.secondary, '보조 텍스트', [...surfaces, ['마우스 오버 배경', tokens['--quiet-hover']]]],
      [palette.accent, '강조색', surfaces],
    ]) {
      const failures = backgrounds.filter(([, color]) => contrast(foreground, color) < 4.5);
      if (failures.length) {
        const labels = failures.map(([name]) => name).join(', ');
        issues.push(title + '의 ' + label + '과(와) ' + labels + ' 대비가 4.5:1보다 낮아요. 색을 더 밝거나 어둡게 조정해 주세요.');
      }
    }
  }
  return issues;
}
