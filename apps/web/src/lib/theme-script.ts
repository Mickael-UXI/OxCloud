// Applied before the first paint so the saved theme never flashes.
export const THEME_SCRIPT = `try{var t=localStorage.getItem('oxc-theme')||(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='dark'}`;
