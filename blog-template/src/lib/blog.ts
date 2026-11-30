const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
const koreanDate = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long', timeZone: 'UTC' });

export const blogTitle = 'DevLog';
export const themeStorageKey = `devlog:blog-theme:${basePath || '/'}`;

export function blogPath(path = '') {
  return path ? `${basePath}/${path.replace(/^\/+|\/+$/g, '')}/` : `${basePath}/`;
}

export function postPath(id: string) {
  return blogPath(`posts/${encodeURIComponent(id)}`);
}

export function formatDate(date: Date) {
  return koreanDate.format(date);
}

export function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}
