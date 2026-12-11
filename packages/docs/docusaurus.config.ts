import type * as Preset from '@docusaurus/preset-classic';
import type { Config } from '@docusaurus/types';
import { themes as prismThemes } from 'prism-react-renderer';

/** Where Board itself runs. The MCP server and the room display API are on the same origin. */
const APP_URL = 'https://board-by-blotch.web.app';
const REPO_URL = 'https://github.com/Blotch-Smart-Frames/Board';

const config: Config = {
  title: 'Board by Blotch',
  tagline: 'Kanban boards and meeting rooms, for people and their AI assistants',
  favicon: 'img/favicon.svg',

  // Published to GitHub Pages by .github/workflows/deploy-docs.yml.
  url: 'https://blotch-smart-frames.github.io',
  baseUrl: '/Board/',
  organizationName: 'Blotch-Smart-Frames',
  projectName: 'Board',
  // GitHub Pages serves `/page` from `page.html`, so pages are written that way, without the
  // redirect a trailing slash would cost.
  trailingSlash: false,

  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: {
    mermaid: true,
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  presets: [
    [
      'classic',
      {
        docs: {
          routeBasePath: '/',
          sidebarPath: './sidebars.ts',
          editUrl: `${REPO_URL}/edit/master/packages/docs/`,
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themes: ['@docusaurus/theme-mermaid'],

  plugins: [require.resolve('docusaurus-lunr-search')],

  themeConfig: {
    colorMode: {
      respectPrefersColorScheme: true,
    },
    navbar: {
      title: 'Board',
      logo: {
        alt: '',
        src: 'img/logo.svg',
        width: 28,
        height: 28,
      },
      items: [
        { type: 'docSidebar', sidebarId: 'guide', label: 'Guide', position: 'left' },
        { type: 'docSidebar', sidebarId: 'blotch', label: 'Blotch frames', position: 'left' },
        { type: 'docSidebar', sidebarId: 'mcp', label: 'AI assistants', position: 'left' },
        { type: 'docSidebar', sidebarId: 'api', label: 'API', position: 'left' },
        { href: REPO_URL, label: 'GitHub', position: 'right' },
        { href: APP_URL, label: 'Open Board', position: 'right', className: 'navbar-open-board' },
      ],
    },
    footer: {
      links: [
        {
          title: 'Board',
          items: [
            { label: 'Open Board', href: APP_URL },
            { label: 'Terms', href: `${APP_URL}/terms.html` },
            { label: 'Privacy', href: `${APP_URL}/privacy.html` },
          ],
        },
        {
          title: 'Developers',
          items: [
            { label: 'MCP server', to: '/mcp' },
            { label: 'Room display API', to: '/api' },
            { label: 'Source on GitHub', href: REPO_URL },
          ],
        },
        {
          title: 'Blotch',
          items: [
            { label: 'Blotch Smart Frames', href: 'https://blotch.ink' },
            { label: 'Blotch docs', href: 'https://docs.blotch.app' },
            { label: 'Blotch Console', href: 'https://console.blotch.app' },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} Blotch Smart Frames`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.vsDark,
      additionalLanguages: ['bash', 'json', 'http', 'typescript'],
    },
    mermaid: {
      theme: { light: 'neutral', dark: 'dark' },
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
