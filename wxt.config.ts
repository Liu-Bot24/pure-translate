import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  hooks: {
    // A popup's <title> would otherwise stand in for the title in the browser's language.
    'build:manifestGenerated': (_wxt, manifest) => {
      if (manifest.action) manifest.action.default_title = '__MSG_extName__';
    },
  },
  manifest: {
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    permissions: ['storage', 'contextMenus', 'scripting'],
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
