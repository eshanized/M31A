import { type ColorsTheme, Theme } from '../../theme.js';

// M31A studio paper & botanical sage/forest surface paired with crisp cobalt accents
const palette = {
  bg: '#f7f9f8',
  bgAlt: '#edf2ef',
  bgHighlight: '#f1f5f3',
  bgFocus: '#e2efe6',
  bgGutter: '#c5d1ca',
  fg: '#161b18',
  fgMuted: '#515e57',
  comment: '#64726a',
  sage: '#2d7a3e',
  mint: '#4ea662',
  forest: '#1f6344',
  sky: '#0369a1',
  blue: '#1d5fa7',
  cyan: '#0f766e',
  green: '#15803d',
  yellow: '#b45309',
  red: '#e57474',
  diffAdd: '#dcfce7',
  diffDelete: '#fee2e2',
};

const m31aLightColors: ColorsTheme = {
  type: 'light',
  Background: palette.bg,
  Foreground: palette.fg,
  LightBlue: palette.sky,
  AccentBlue: palette.blue,
  AccentPurple: palette.sage,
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
  GradientColors: [palette.forest, palette.mint, palette.sage],
};

export const M31aLight: Theme = new Theme(
  'M31A Light',
  'light',
  {
    hljs: {
      display: 'block',
      overflowX: 'auto',
      padding: '0.5em',
      background: palette.bg,
      color: palette.fg,
    },
    'hljs-keyword': {
      color: palette.sage,
    },
    'hljs-literal': {
      color: palette.sky,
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
      color: palette.sky,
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
      color: palette.sage,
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
      color: palette.sage,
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
      color: palette.sky,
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
  m31aLightColors,
);
