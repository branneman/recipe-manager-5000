// The build-time defines esbuild injects into the client bundle (pass 1 of
// client/build.ts). Task 3.3, controller ruling 1: __RM5K_MODE__ gates
// service-worker registration on production builds — a dedicated define
// because eslint's no-restricted-globals bars `process` in client/src, so
// process.env.NODE_ENV cannot be read there. Like the SW pass's defines,
// these exist only inside a bundle; nothing under node --test imports the
// modules that read them.
declare const __RM5K_MODE__: 'production' | 'development'
