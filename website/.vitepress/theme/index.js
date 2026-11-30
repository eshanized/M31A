import DefaultTheme from 'vitepress/theme';
import DocCards from './components/DocCards.vue';
import TerminalShowcase from './components/TerminalShowcase.vue';
import './custom.css';

/** @type {import('vitepress').Theme} */
export default {
  extends: DefaultTheme,
  enhanceApp({app}) {
    app.component('DocCards', DocCards);
    app.component('TerminalShowcase', TerminalShowcase);
  },
};
