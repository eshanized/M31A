import { Box, Text } from 'ink';
import { getProviderSummary } from './UserIdentity.js';
import { Tips } from './Tips.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { useConfig } from '../contexts/ConfigContext.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { Banner } from './Banner.js';
import { useBanner } from '../hooks/useBanner.js';
import { useTips } from '../hooks/useTips.js';
import { theme } from '../semantic-colors.js';
import { ThemedGradient } from './ThemedGradient.js';
import { CliSpinner } from './CliSpinner.js';
import { HorizontalLine } from './shared/HorizontalLine.js';
import { isCompactWidth } from '../utils/isNarrowWidth.js';
import { Icon } from '../icons/index.js';

interface AppHeaderProps {
  version: string;
  showDetails?: boolean;
}

export const AppHeader = ({ version, showDetails = true }: AppHeaderProps) => {
  const settings = useSettings();
  const config = useConfig();
  const {
    terminalWidth,
    mainAreaWidth,
    sidebarWidth,
    bannerData,
    bannerVisible,
    updateInfo,
    isConfigInitialized,
  } = useUIState();
  const contentWidth = mainAreaWidth || terminalWidth || 80;
  const hasSidebar = (sidebarWidth ?? 0) > 0;

  const { bannerText } = useBanner(bannerData);
  const { showTips } = useTips();

  const authType = config.getContentGeneratorConfig()?.authType;
  const loggedOut = isConfigInitialized && !authType;
  const providerSummary = getProviderSummary(config);

  const showHeader = !(
    settings.merged.ui.hideBanner || config.getScreenReader()
  );

  const isNarrow = isCompactWidth(contentWidth);

  const shouldShowProviderStatus =
    showDetails &&
    settings.merged.ui.showUserIdentity !== false &&
    (!hasSidebar || loggedOut || Boolean(providerSummary?.isWarning));

  const statusNode = shouldShowProviderStatus ? (
    providerSummary ? (
      <Text
        color={
          providerSummary.isWarning
            ? theme.status.warning
            : theme.status.success
        }
        wrap="truncate-end"
      >
        {providerSummary.isWarning ? (
          <Icon name="warning" color={theme.status.warning} trailingSpace />
        ) : (
          <Icon name="active" color={theme.status.success} trailingSpace />
        )}
        {providerSummary.label}
      </Text>
    ) : loggedOut ? (
      <Text color={theme.status.warning} wrap="truncate-end">
        <Icon name="pending" color={theme.status.warning} trailingSpace />
        Not configured
      </Text>
    ) : null
  ) : null;

  const hasTipsBelow =
    !(settings.merged.ui.hideTips || config.getScreenReader()) && showTips;
  const hasBannerBelow = Boolean(bannerVisible && bannerText);

  return (
    <Box flexDirection="column" width="100%">
      {showHeader && (
        <Box
          flexDirection="column"
          width="100%"
          marginBottom={showDetails && !hasTipsBelow && !hasBannerBelow ? 1 : 0}
        >
          <Box
            flexDirection={isNarrow ? 'column' : 'row'}
            justifyContent="space-between"
            alignItems={isNarrow ? 'flex-start' : 'center'}
            width="100%"
          >
            <Box flexDirection="row" alignItems="center">
              <ThemedGradient bold>
                <Icon name="agent" trailingSpace />
                M31A
              </ThemedGradient>
              <Text color={theme.text.secondary}> v{version}</Text>
              {updateInfo?.isUpdating && (
                <Box marginLeft={2}>
                  <Text color={theme.text.secondary}>
                    <CliSpinner altText="Updating" /> Updating
                  </Text>
                </Box>
              )}
            </Box>
            {statusNode}
          </Box>
          {showDetails && <HorizontalLine dim />}
        </Box>
      )}

      {bannerVisible && bannerText && (
        <Banner
          width={contentWidth}
          bannerText={bannerText}
          isWarning={bannerData.warningText !== ''}
        />
      )}

      {!(settings.merged.ui.hideTips || config.getScreenReader()) &&
        showTips && <Tips config={config} />}
    </Box>
  );
};
