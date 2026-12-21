// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces

/** The commit date of the build (ISO 8601), injected by Vite's define (issue #704) */
declare const __APP_BUILD_DATE__: string;

declare global {
  namespace App {
    // interface Error {}
    // interface Locals {}
    // interface PageData {}
    // interface PageState {}
    // interface Platform {}
  }
}
