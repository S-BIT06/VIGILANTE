// Runs before the first paint so the theme never flashes. Light unless dark was chosen.
var theme = 'light';
try {
  if (localStorage.getItem('vigilante_theme_v22') === 'dark') theme = 'dark';
} catch (e) {}
document.documentElement.dataset.theme = theme;
if (theme === 'dark') {
  document.querySelector('link[rel="icon"]').setAttribute('href', '/owl-dark.svg');
  document.querySelector('meta[name="theme-color"]').setAttribute('content', '#000000');
}
