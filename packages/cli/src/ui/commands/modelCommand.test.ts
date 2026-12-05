import { describe, it, expect, beforeEach, vi } from 'vitest';
import { modelCommand } from './modelCommand.js';
import { type CommandContext } from './types.js';
import { createMockCommandContext } from '../../test-utils/mockCommandContext.js';
import type { Config } from '@m31a/core';
import { MessageType } from '../types.js';

describe('modelCommand', () => {
  let mockContext: CommandContext;

  beforeEach(() => {
    mockContext = createMockCommandContext();
  });

  it('should return a dialog action to open the model dialog when no args', async () => {
    if (!modelCommand.action) {
      throw new Error('The model command must have an action.');
    }

    const result = await modelCommand.action(mockContext, '');

    expect(result).toEqual({
      type: 'dialog',
      dialog: 'model',
    });
  });

  describe('manage subcommand', () => {
    it('should return a dialog action to open the model dialog', async () => {
      const manageCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'manage',
      );
      expect(manageCommand).toBeDefined();

      const result = await manageCommand!.action!(mockContext, '');

      expect(result).toEqual({
        type: 'dialog',
        dialog: 'model',
      });
    });
  });

  describe('set subcommand', () => {
    it('should set the model and log the command', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      expect(setCommand).toBeDefined();

      const mockSetModel = vi.fn();
      mockContext.services.agentContext = {
        setModel: mockSetModel,
        getUserId: vi.fn().mockReturnValue('test-user'),
        getUsageStatisticsEnabled: vi.fn().mockReturnValue(true),
        getSessionId: vi.fn().mockReturnValue('test-session'),
        getContentGeneratorConfig: vi
          .fn()
          .mockReturnValue({ authType: 'test-auth' }),
        isInteractive: vi.fn().mockReturnValue(true),
        getExperiments: vi.fn().mockReturnValue({ experimentIds: [] }),
        getPolicyEngine: vi.fn().mockReturnValue({
          getApprovalMode: vi.fn().mockReturnValue('auto'),
        }),
        get config() {
          return this;
        },
      } as unknown as Config;

      await setCommand!.action!(
        mockContext,
        'nvidia/nemotron-3-ultra-550b-a55b',
      );

      expect(mockSetModel).toHaveBeenCalledWith(
        'nvidia/nemotron-3-ultra-550b-a55b',
        true,
      );
      expect(mockContext.ui.addItem).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MessageType.INFO,
          text: expect.stringContaining(
            'Model set to nvidia/nemotron-3-ultra-550b-a55b',
          ),
        }),
      );
    });

    it('should set the model with persistence when --persist is used', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      const mockSetModel = vi.fn();
      mockContext.services.agentContext = {
        setModel: mockSetModel,
        getUserId: vi.fn().mockReturnValue('test-user'),
        getUsageStatisticsEnabled: vi.fn().mockReturnValue(true),
        getSessionId: vi.fn().mockReturnValue('test-session'),
        getContentGeneratorConfig: vi
          .fn()
          .mockReturnValue({ authType: 'test-auth' }),
        isInteractive: vi.fn().mockReturnValue(true),
        getExperiments: vi.fn().mockReturnValue({ experimentIds: [] }),
        getPolicyEngine: vi.fn().mockReturnValue({
          getApprovalMode: vi.fn().mockReturnValue('auto'),
        }),
        get config() {
          return this;
        },
      } as unknown as Config;

      await setCommand!.action!(
        mockContext,
        'nvidia/nemotron-3-ultra-550b-a55b --persist',
      );

      expect(mockSetModel).toHaveBeenCalledWith(
        'nvidia/nemotron-3-ultra-550b-a55b',
        false,
      );
      expect(mockContext.ui.addItem).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MessageType.INFO,
          text: expect.stringContaining(
            'Model set to nvidia/nemotron-3-ultra-550b-a55b (persisted)',
          ),
        }),
      );
    });

    it('should show error if no model name is provided', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      await setCommand!.action!(mockContext, '');

      expect(mockContext.ui.addItem).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('Usage: /model set <model-name>'),
        }),
      );
    });

    it('should show usage error if only --persist flag is provided without a model name', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      const mockSetModel = vi.fn();
      mockContext.services.agentContext = {
        setModel: mockSetModel,
        get config() {
          return this;
        },
      } as unknown as Config;

      await setCommand?.action?.(mockContext, '--persist');

      expect(mockSetModel).not.toHaveBeenCalled();
      expect(mockContext.ui.addItem).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining('Usage: /model set <model-name>'),
        }),
      );
    });

    it('should reject invalid model names and not update the configured model', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      const mockSetModel = vi.fn();
      mockContext.services.agentContext = {
        setModel: mockSetModel,
        get config() {
          return this;
        },
      } as unknown as Config;

      await setCommand?.action?.(mockContext, 'nonexistent-model-name');

      expect(mockSetModel).not.toHaveBeenCalled();
      expect(mockContext.ui.addItem).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MessageType.ERROR,
          text: expect.stringContaining(
            'Invalid model "nonexistent-model-name"',
          ),
        }),
      );
    });

    it('should accept custom model aliases configured in settings', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      const mockSetModel = vi.fn();
      mockContext.services.agentContext = {
        setModel: mockSetModel,
        getUserId: vi.fn().mockReturnValue('test-user'),
        getUsageStatisticsEnabled: vi.fn().mockReturnValue(true),
        getSessionId: vi.fn().mockReturnValue('test-session'),
        getContentGeneratorConfig: vi
          .fn()
          .mockReturnValue({ authType: 'test-auth' }),
        isInteractive: vi.fn().mockReturnValue(true),
        getExperiments: vi.fn().mockReturnValue({ experimentIds: [] }),
        getPolicyEngine: vi.fn().mockReturnValue({
          getApprovalMode: vi.fn().mockReturnValue('auto'),
        }),
        get config() {
          return this;
        },
      } as unknown as Config;
      mockContext.services.settings.merged.modelConfigs = {
        ...mockContext.services.settings.merged.modelConfigs,
        customAliases: {
          'my-custom-alias': {
            modelConfig: { model: 'm31a-2.5-flash' },
          },
        },
      };

      await setCommand?.action?.(mockContext, 'my-custom-alias');

      expect(mockSetModel).toHaveBeenCalledWith('my-custom-alias', true);
    });

    it('should support --provider and --persist via config.selectModel', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      const mockSelectModel = vi.fn().mockResolvedValue(undefined);
      mockContext.services.agentContext = {
        selectModel: mockSelectModel,
        setModel: vi.fn(),
        getActiveProvider: vi.fn().mockReturnValue('nvidia-nim'),
        getUserId: vi.fn().mockReturnValue('test-user'),
        getUsageStatisticsEnabled: vi.fn().mockReturnValue(true),
        getSessionId: vi.fn().mockReturnValue('test-session'),
        getContentGeneratorConfig: vi
          .fn()
          .mockReturnValue({ authType: 'nvidia-nim' }),
        isInteractive: vi.fn().mockReturnValue(true),
        getExperiments: vi.fn().mockReturnValue({ experimentIds: [] }),
        getPolicyEngine: vi.fn().mockReturnValue({
          getApprovalMode: vi.fn().mockReturnValue('auto'),
        }),
        get config() {
          return this;
        },
      } as unknown as Config;

      await setCommand?.action?.(
        mockContext,
        'llama-3.3-70b-versatile --provider groq --persist',
      );

      expect(mockSelectModel).toHaveBeenCalledWith(
        { providerId: 'groq', modelId: 'llama-3.3-70b-versatile' },
        expect.objectContaining({ isTemporary: false }),
      );
      expect(mockContext.ui.addItem).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MessageType.INFO,
          text: expect.stringContaining('groq'),
        }),
      );
    });

    it('should provide completion suggestions matching partial model names', async () => {
      const setCommand = modelCommand.subCommands?.find(
        (c) => c.name === 'set',
      );
      expect(setCommand?.completion).toBeDefined();

      const suggestions = await setCommand?.completion?.(mockContext, 'fl');
      expect(suggestions).toBeDefined();
      expect(suggestions).toContain('flash');
      expect(suggestions).toContain('flash-lite');
      expect(suggestions?.every((s) => s.startsWith('fl'))).toBe(true);
    });
  });

  it('should forward arguments directly on /model <model-name> to set subcommand', async () => {
    const mockSetModel = vi.fn();
    mockContext.services.agentContext = {
      setModel: mockSetModel,
      getUserId: vi.fn().mockReturnValue('test-user'),
      getUsageStatisticsEnabled: vi.fn().mockReturnValue(true),
      getSessionId: vi.fn().mockReturnValue('test-session'),
      getContentGeneratorConfig: vi
        .fn()
        .mockReturnValue({ authType: 'test-auth' }),
      isInteractive: vi.fn().mockReturnValue(true),
      getExperiments: vi.fn().mockReturnValue({ experimentIds: [] }),
      getPolicyEngine: vi.fn().mockReturnValue({
        getApprovalMode: vi.fn().mockReturnValue('auto'),
      }),
      get config() {
        return this;
      },
    } as unknown as Config;

    await modelCommand.action?.(mockContext, 'flash');

    expect(mockSetModel).toHaveBeenCalledWith('flash', true);
    expect(mockContext.ui.addItem).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MessageType.INFO,
        text: expect.stringContaining('Model set to flash'),
      }),
    );
  });

  it('should have the correct name and description', () => {
    expect(modelCommand.name).toBe('model');
    expect(modelCommand.description).toBe('Manage model configuration');
  });
});
