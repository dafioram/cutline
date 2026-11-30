// Installation is offered only after Chrome provides a prompt. Keep help available
// when installation is suppressed (already installed, private mode or device policy).
import { h } from './dom.js';
import { modal, toast } from './dialogs.js';

let deferredPrompt = null;
let installed = false;
let prompting = false;

export function isAppWindow() {
  return installed || window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: minimal-ui)').matches;
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = event;
});

window.addEventListener('appinstalled', () => {
  installed = true;
  deferredPrompt = null;
});

export async function installApp() {
  if (prompting || isAppWindow()) return;
  if (deferredPrompt) {
    // Consume each event once, and call prompt synchronously in the click handler
    // so the browser still has the user's activation.
    const event = deferredPrompt;
    deferredPrompt = null;
    prompting = true;
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice.outcome === 'dismissed') toast('Installation cancelled. You can keep editing in this tab.');
    } catch (error) {
      console.warn('Install prompt unavailable:', error);
      showInstallHelp();
    } finally {
      prompting = false;
    }
    return;
  }
  showInstallHelp();
}

function showInstallHelp() {
  modal({
    title: 'Install Cutline',
    body: h('div', {},
      h('p', {}, 'Open the hosted Cutline site in a regular Chrome window on your Chromebook, Windows PC, Mac or Linux computer. Edge also supports installation.'),
      h('p', {}, 'Use the install icon in the address bar, or open Chrome’s ⋮ menu → Cast, save, and share → Install page as app. Menu wording varies by Chrome version.'),
      h('p', {}, 'If Install is missing, check your launcher for an existing Cutline app, leave Guest or Incognito mode, and update Chrome. On a school or work Chromebook, your administrator may restrict app installation.'),
      h('p', {}, 'You can keep editing in this tab without installing. Keep it open and online for the first load so the offline app files can finish downloading.'),
    ),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
}
