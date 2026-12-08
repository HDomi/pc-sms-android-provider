export type Theme = 'dark' | 'light';

const KEY = 'theme';

/** 저장된 테마. 처음 실행이면 다크. */
export function loadTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // 저장 못 해도 이번 실행에는 적용된다
  }
}
