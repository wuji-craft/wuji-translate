import { defineConfig } from 'wxt';
import { pageScopePreviewCommand } from './shared/page-batch';

export default defineConfig({
  //关闭 WXT 自动打开浏览器
  webExt: {
    disabled: true,
  },
  modules: ['@wxt-dev/module-vue'],
  manifestVersion: 3,
  manifest: ({ command, browser }) => ({
    name: '__MSG_extStoreName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    ...(browser === 'firefox' ? {
      browser_specific_settings: {
        gecko: {
          id: 'wuji-translate@wuji-craft.github.io',
          strict_min_version: '140.0',
          data_collection_permissions: {
            required: ['websiteContent'],
          },
        },
      },
    } : {}),
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    permissions: ['storage', 'activeTab', 'contextMenus', 'scripting', ...(browser === 'chrome' || browser === 'edge' ? ['favicon' as const] : [])],
    commands: {
      'translate-page': {
        suggested_key: { default: 'Alt+A', mac: 'Alt+A' },
        description: '__MSG_contextMenuTranslateCommand__',
      },
      ...(command === 'serve' ? {
        [pageScopePreviewCommand]: {
          suggested_key: { default: 'Alt+Shift+M' },
          description: '__MSG_pageScopePreviewTitle__',
        },
      } : {}),
    },
    web_accessible_resources: [{
      resources: ['icon/32.png', 'content-scripts/selection.css'],
      matches: ['http://*/*', 'https://*/*'],
    }],
    host_permissions: ['http://*/*', 'https://*/*'],
    action: {
      default_title: '__MSG_extName__',
      default_icon: { 16: 'icon/16.png', 32: 'icon/32.png' },
    },
  }),
});
