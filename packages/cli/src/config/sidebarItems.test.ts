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
      expect(ALL_ITEMS.map((i) => i.id)).toEqual([
        'workspace',
        'git-branch',
        'sandbox',
        'model-name',
        'context-used',
        'code-changes',
        'token-count',
      ]);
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
        'status-and-todos',
      );
      expect(AUTOMATIC_SIDEBAR_SECTIONS.map((s) => s.id)).not.toContain(
        'api-key-status',
      );
    });

    it('registers display toggles for the non-ordered sidebar blocks', () => {
      expect(DISPLAY_TOGGLES.map((t) => t.id)).toEqual([
        'provider-badge',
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

    it('handles combination of settings', () => {
      const settings = createMockSettings({
        ui: {
          sidebar: {
            hideCWD: true,
            hideModelInfo: true,
            hideContextPercentage: false,
          },
        },
      }).merged;
      const items = deriveItemsFromLegacySettings(settings);
      expect(items).toEqual(['git-branch', 'sandbox', 'context-used']);
    });
  });

  describe('resolveSidebarState', () => {
    it('filters out removed sidebar item ids from persisted items', () => {
      const settings = createMockSettings({
        ui: {
          sidebar: {
            items: [
              'workspace',
              'auth',
              'memory-usage',
              'hostname',
              'session-id',
              'mcp-status',
              'skill-activity',
              'openrouter-quota',
              'model-name',
            ],
          },
        },
      }).merged;

      const state = resolveSidebarState(settings);
      expect(state.orderedIds).toEqual([
        'workspace',
        'model-name',
        'git-branch',
        'sandbox',
        'context-used',
        'code-changes',
        'token-count',
      ]);
      expect(state.selectedIds).toEqual(new Set(['workspace', 'model-name']));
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

    it('does not reintroduce removed items when a custom item list omits them', () => {
      const settings = createMockSettings({
        ui: { sidebar: { items: ['workspace', 'model-name'] } },
      }).merged;
      const state = resolveSidebarState(settings);
      for (const removedId of [
        'mcp-status',
        'skill-activity',
        'openrouter-quota',
        'auth',
        'memory-usage',
        'session-id',
        'hostname',
      ]) {
        expect(state.orderedIds).not.toContain(removedId);
        expect(state.selectedIds.has(removedId)).toBe(false);
      }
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
