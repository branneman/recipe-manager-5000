// esbuild bundles the stylesheets; TypeScript needs the side-effect import of
// './style.css' in main.tsx to resolve. No CSS Modules yet — when one arrives
// (esbuild's local-css loader), declare '*.module.css' here first, ahead of the
// plain '*.css' pattern.
declare module '*.css' {}
