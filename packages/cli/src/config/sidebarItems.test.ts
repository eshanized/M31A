import { describe, it, expect } from 'vitest';
import {
  ALL_ITEMS,
  AUTOMATIC_SIDEBAR_SECTIONS,
  DISPLAY_TOGGLES,
  deriveItemsFromLegacySettings,
  resolveSidebarState,
} from './sidebarItems.js';
import { createMockSettings } from '../test-utils/settings.js';

describe('sidebarItems', () => {
  describe('section classification', () => {
    it('classifies every registry item as configurable', () => {
      expect(ALL_ITEMS.length).toBeGreaterThan(0);
      for (const item of ALL_ITEMS) {
        expect(item.kind).toBe('configurable');
      }
      expect(ALL_ITEMS.map((i) => i.id)).toContain('openrouter-quota');
      expect(ALL_ITEMS.map((i) => i.id)).toContain('mcp-status');
    });

    it('documents automatic sections disjoint from configurable items', () => {
      const configurableIds = new Set<string>(ALL_ITEMS.map((i) => i.id));
      expect(AUTOMATIC_SIDEBAR_SECTIONS.length).toBeGreaterThan(0);
      for (const section of AUTOMATIC_SIDEBAR_SECTIONS) {
        expect(configurableIds.has(section.id)).toBe(false);
        expect(section.label.length).toBeGreaterThan(0);
        expect(section.description.length).toBeGreaterThan(0);
      }
      expect(AUTOMATIC_SIDEBAR_SECTIONS.map((s) => s.id)).toContain(
        'api-key-status',
      );
    });

    it('registers display toggles for the non-ordered sidebar blocks', () => {
      expect(DISPLAY_TOGGLES.map((t) => t.id)).toEqual([
        'provider-badge',
        'api-keys',
        'session-status',
        'footer',
      ]);
      for (const toggle of DISPLAY_TOGGLES) {
        expect(toggle.setting).toMatch(/^ui\.sidebar\.show[A-Z]/);
        expect(toggle.label.length).toBeGreaterThan(0);
        expect(toggle.description.length).toBeGreaterThan(0);
      }
    });
  });

  describe('deriveItemsFromLegacySettings', () => {
    it('returns defaults when no legacy settings are customized', () => {
      const settings = createMockSettings({
        ui: { sidebar: { hideContextPercentage: true } },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).toEqual([
        'workspace',
        'git-branch',
        'sandbox',
        'model-name',
        'openrouter-quota',
        'mcp-status',
      ]);
    });

    it('removes workspace when hideCWD is true', () => {
      const settings = createMockSettings({
        ui: { sidebar: { hideCWD: true, hideContextPercentage: true } },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).not.toContain('workspace');
    });

    it('removes sandbox when hideSandboxStatus is true', () => {
      const settings = createMockSettings({
        ui: {
          sidebar: { hideSandboxStatus: true, hideContextPercentage: true },
        },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).not.toContain('sandbox');
    });

    it('removes model-name and context-used when hideModelInfo is true', () => {
      const settings = createMockSettings({
        ui: { sidebar: { hideModelInfo: true, hideContextPercentage: true } },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).not.toContain('model-name');
      expect(items).not.toContain('context-used');
    });

    it('includes context-used when hideContextPercentage is false', () => {
      const settings = createMockSettings({
        ui: { sidebar: { hideContextPercentage: false } },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).toContain('context-used');
      // Should be after model-name
      const modelIdx = items.indexOf('model-name');
      const contextIdx = items.indexOf('context-used');
      expect(contextIdx).toBe(modelIdx + 1);
    });

    it('includes memory-usage when showMemoryUsage is true', () => {
      const settings = createMockSettings({
        ui: { showMemoryUsage: true, sidebar: { hideContextPercentage: true } },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).toContain('memory-usage');
    });

    it('handles combination of settings', () => {
      const settings = createMockSettings({
        ui: {
          showMemoryUsage: true,
          sidebar: {
            hideCWD: true,
            hideModelInfo: true,
            hideContextPercentage: false,
          },
        },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).toEqual([
        'git-branch',
        'sandbox',
        'openrouter-quota',
        'mcp-status',
        'context-used',
        'memory-usage',
      ]);
    });
  });

  describe('resolveSidebarState', () => {
    it('filters out auth item when showUserIdentity is false', () => {
      const settings = createMockSettings({
        ui: {
          showUserIdentity: false,
          sidebar: {
            items: ['workspace', 'auth', 'model-name'],
          },
        },
      }).merged;

      const state = resolveSidebarState(settings);
      expect(state.orderedIds).not.toContain('auth');
      expect(state.selectedIds.has('auth')).toBe(false);
      // It should also not be in the 'others' part of orderedIds
      expect(state.orderedIds).toEqual([
        'workspace',
        'model-name',
        'git-branch',
        'sandbox',
        'openrouter-quota',
        'context-used',
        'memory-usage',
        'session-id',
        'hostname',
        'code-changes',
        'token-count',
        'mcp-status',
        'skill-activity',
      ]);
    });

    it('includes auth item when showUserIdentity is true', () => {
      const settings = createMockSettings({
        ui: {
          showUserIdentity: true,
          sidebar: {
            items: ['workspace', 'auth', 'model-name'],
          },
        },
      }).merged;

      const state = resolveSidebarState(settings);
      expect(state.orderedIds).toContain('auth');
      expect(state.selectedIds.has('auth')).toBe(true);
    });

    it('includes auth item by default when showUserIdentity is undefined (defaults to true)', () => {
      const settings = createMockSettings({
        ui: {
          sidebar: {
            items: ['workspace', 'auth', 'model-name'],
          },
        },
      }).merged;

      const state = resolveSidebarState(settings);
      expect(state.orderedIds).toContain('auth');
      expect(state.selectedIds.has('auth')).toBe(true);
    });

    it('includes context-used in selectedIds when hideContextPercentage is false and items is undefined', () => {
      const settings = createMockSettings({
        ui: {
          sidebar: {
            hideContextPercentage: false,
          },
        },
      }).merged;

      const state = resolveSidebarState(settings);
      expect(state.selectedIds.has('context-used')).toBe(true);
      expect(state.orderedIds).toContain('context-used');
    });

    it('does not include context-used in selectedIds when hideContextPercentage is true (default)', () => {
      const settings = createMockSettings({
        ui: {
          sidebar: {
            hideContextPercentage: true,
          },
        },
      }).merged;

      const state = resolveSidebarState(settings);
      expect(state.selectedIds.has('context-used')).toBe(false);
      // context-used should still be in orderedIds (as unselected)
      expect(state.orderedIds).toContain('context-used');
    });

    it('does not reintroduce MCP status when a custom item list omits it', () => {
      const settings = createMockSettings({
        ui: { sidebar: { items: ['workspace', 'model-name'] } },
      }).merged;
      const state = resolveSidebarState(settings);
      expect(state.orderedIds).toContain('mcp-status');
      expect(state.selectedIds.has('mcp-status')).toBe(false);
    });

    it('persisted items array takes precedence over hideContextPercentage', () => {
      const settings = createMockSettings({
        ui: {
          sidebar: {
            items: ['workspace', 'model-name'],
            hideContextPercentage: false,
          },
        },
      }).merged;

      const state = resolveSidebarState(settings);
      // items array explicitly omits context-used, so it should not be selected
      expect(state.selectedIds.has('context-used')).toBe(false);
    });
  });
});
