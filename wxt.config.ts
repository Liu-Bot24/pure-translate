import { defineConfig } from 'wxt';
import { version } from './package.json';

export default defineConfig({
  srcDir: 'src',
  hooks: {
    // A cold start with an updated unpacked extension can reuse a cached worker
    // at the old URL. WXT uses this name for both the bundle and the manifest.
    'entrypoints:resolved': (wxt, entries) => {
      if (wxt.config.command !== 'build') return;
      const worker = entries.find(entry => entry.type === 'background');
      if (worker) worker.name = 'background-index-' + version;
    },
    // The toolbar shows the short brand: extName is the longer store title, and a popup's <title> would not follow the browser's language.
    'build:manifestGenerated': (_wxt, manifest) => {
      if (manifest.action) manifest.action.default_title = '__MSG_brandName__';
    },
  },
  manifest: {
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    permissions: ['storage', 'contextMenus', 'scripting', 'declarativeNetRequestWithHostAccess'],
    host_permissions: ['<all_urls>'],
    commands: {
      'toggle-translation': {
        suggested_key: { default: 'Alt+A' },
        description: '__MSG_commandToggle__',
      },
      'cycle-display': {
        suggested_key: { default: 'Alt+W' },
        description: '__MSG_commandDisplay__',
      },
      'translate-selection': {
        suggested_key: { default: 'Alt+S' },
        description: '__MSG_commandSelection__',
      },
    },
  },
});
