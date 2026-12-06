import { type ColorsTheme, Theme } from '../../theme.js';

// M31A obsidian graphite & refined violet/cobalt palette aligned with M31A.svg
const palette = {
  bg: '#111216',
  bgAlt: '#181a20',
  bgHighlight: '#16181e',
  bgFocus: '#212530',
  bgGutter: '#383e4d',
  fg: '#eceef4',
  fgMuted: '#8d95a8',
  comment: '#757e93',
  violet: '#a78bfa',
  lavender: '#c4b5fd',
  indigo: '#7c5cff',
  blue: '#7aa2f7',
  cyan: '#5fd4c8',
  green: '#4cc38a',
  yellow: '#e5a93c',
  red: '#e55d67',
  diffAdd: '#132a22',
  diffDelete: '#32171d',
};

const m31aDarkColors: ColorsTheme = {
  type: 'dark',
  Background: palette.bg,
  Foreground: palette.fg,
  LightBlue: palette.lavender,
  AccentBlue: palette.blue,
  AccentPurple: palette.violet,
  AccentCyan: palette.cyan,
  AccentGreen: palette.green,
  AccentYellow: palette.yellow,
  AccentRed: palette.red,
  DiffAdded: palette.diffAdd,
  DiffRemoved: palette.diffDelete,
  Comment: palette.comment,
  Gray: palette.fgMuted,
  DarkGray: palette.bgGutter,
  InputBackground: palette.bgAlt,
  MessageBackground: palette.bgHighlight,
  FocusBackground: palette.bgFocus,
  FocusColor: palette.blue,
  GradientColors: [palette.lavender, palette.violet, palette.indigo],
};

export const M31aDark: Theme = new Theme(
  'M31A',
  'dark',
  {
    hljs: {
      display: 'block',
      overflowX: 'auto',
      padding: '0.5em',
      background: palette.bg,
      color: palette.fg,
    },
    'hljs-keyword': {
      color: palette.violet,
    },
    'hljs-literal': {
      color: palette.lavender,
    },
    'hljs-symbol': {
      color: palette.cyan,
    },
    'hljs-name': {
      color: palette.red,
    },
    'hljs-link': {
      color: palette.blue,
      textDecoration: 'underline',
    },
    'hljs-built_in': {
      color: palette.cyan,
    },
    'hljs-type': {
      color: palette.yellow,
    },
    'hljs-number': {
      color: palette.lavender,
    },
    'hljs-class': {
      color: palette.yellow,
    },
    'hljs-string': {
      color: palette.green,
    },
    'hljs-meta-string': {
      color: palette.green,
    },
    'hljs-regexp': {
      color: palette.cyan,
    },
    'hljs-template-tag': {
      color: palette.violet,
    },
    'hljs-subst': {
      color: palette.fg,
    },
    'hljs-function': {
      color: palette.blue,
    },
    'hljs-title': {
      color: palette.blue,
    },
    'hljs-params': {
      color: palette.fg,
    },
    'hljs-formula': {
      color: palette.fg,
    },
    'hljs-comment': {
      color: palette.comment,
      fontStyle: 'italic',
    },
    'hljs-quote': {
      color: palette.comment,
      fontStyle: 'italic',
    },
    'hljs-doctag': {
      color: palette.cyan,
    },
    'hljs-meta': {
      color: palette.fgMuted,
    },
    'hljs-meta-keyword': {
      color: palette.violet,
    },
    'hljs-tag': {
      color: palette.red,
    },
    'hljs-variable': {
      color: palette.fg,
    },
    'hljs-template-variable': {
      color: palette.red,
    },
    'hljs-attr': {
      color: palette.yellow,
    },
    'hljs-attribute': {
      color: palette.yellow,
    },
    'hljs-builtin-name': {
      color: palette.cyan,
    },
    'hljs-section': {
      color: palette.blue,
      fontWeight: 'bold',
    },
    'hljs-emphasis': {
      fontStyle: 'italic',
    },
    'hljs-strong': {
      fontWeight: 'bold',
    },
    'hljs-bullet': {
      color: palette.yellow,
    },
    'hljs-selector-tag': {
      color: palette.red,
    },
    'hljs-selector-id': {
      color: palette.blue,
    },
    'hljs-selector-class': {
      color: palette.yellow,
    },
    'hljs-selector-attr': {
      color: palette.cyan,
    },
    'hljs-selector-pseudo': {
      color: palette.lavender,
    },
    'hljs-addition': {
      backgroundColor: palette.diffAdd,
      display: 'inline-block',
      width: '100%',
    },
    'hljs-deletion': {
      backgroundColor: palette.diffDelete,
      display: 'inline-block',
      width: '100%',
    },
  },
  m31aDarkColors,
);
