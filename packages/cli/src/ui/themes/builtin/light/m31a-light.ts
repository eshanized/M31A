/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { type ColorsTheme, Theme } from '../../theme.js';

// M31A light surface paired with violet/indigo brand accents from M31A.svg
const palette = {
  bg: '#f7f5ff',
  bgAlt: '#ece7ff',
  bgHighlight: '#f0ecff',
  bgFocus: '#e4dcff',
  bgGutter: '#cfc6f0',
  fg: '#1c1630',
  fgMuted: '#5b527a',
  comment: '#756a99',
  violet: '#7c3aed',
  lavender: '#9a68ff',
  indigo: '#6636ca',
  blue: '#4f46e5',
  cyan: '#0d9488',
  green: '#15803d',
  yellow: '#b45309',
  red: '#dc2626',
  diffAdd: '#dcfce7',
  diffDelete: '#fee2e2',
};

const m31aLightColors: ColorsTheme = {
  type: 'light',
  Background: palette.bg,
  Foreground: palette.fg,
  LightBlue: palette.indigo,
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
  FocusColor: palette.violet,
  GradientColors: [palette.indigo, palette.lavender, palette.violet],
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
      color: palette.violet,
    },
    'hljs-literal': {
      color: palette.indigo,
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
      color: palette.indigo,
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
      color: palette.indigo,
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
