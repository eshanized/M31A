import { useEffect, useState } from 'react';
import {
  type Config,
  coreEvents,
  MCPDiscoveryState,
  CoreEvent,
} from '@m31a/core';

export function useMcpReadiness(config: Config) {
  const manager = config.getMcpClientManager();
  const [discoveryState, setDiscoveryState] = useState<MCPDiscoveryState>(
    () => manager?.getDiscoveryState() ?? MCPDiscoveryState.NOT_STARTED,
  );
  const [mcpServerCount, setMcpServerCount] = useState<number>(
    () => manager?.getMcpServerCount() ?? 0,
  );

  useEffect(() => {
    const onChange = () => {
      const currentManager = config.getMcpClientManager();
      setDiscoveryState(
        currentManager?.getDiscoveryState() ?? MCPDiscoveryState.NOT_STARTED,
      );
      setMcpServerCount(currentManager?.getMcpServerCount() ?? 0);
    };

    coreEvents.on(CoreEvent.McpClientUpdate, onChange);
    return () => {
      coreEvents.off(CoreEvent.McpClientUpdate, onChange);
    };
  }, [config]);

  const isMcpReady =
    discoveryState === MCPDiscoveryState.COMPLETED ||
    (discoveryState === MCPDiscoveryState.NOT_STARTED && mcpServerCount === 0);

  return { discoveryState, mcpServerCount, isMcpReady };
}
