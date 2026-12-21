import { Box, Text } from 'ink';
import { getProviderSummary } from './UserIdentity.js';
import { useSettings } from '../contexts/SettingsContext.js';
import { useConfig } from '../contexts/ConfigContext.js';
import { useUIState } from '../contexts/UIStateContext.js';
import { Banner } from './Banner.js';
import { useBanner } from '../hooks/useBanner.js';
import { theme } from '../semantic-colors.js';
import { ThemedGradient } from './ThemedGradient.js';
import { CliSpinner } from './CliSpinner.js';
import { isCompactWidth } from '../utils/isNarrowWidth.js';
import { Icon, type IconName } from '../icons/index.js';

interface AppHeaderProps {
  version: string;
  showDetails?: boolean;
}

interface HeaderStatus {
  icon: IconName;
  color: string;
  label: string;
  emphasize: boolean;
}

const RULE_ACCENT_WIDTH = 12;
const RULE_FALLBACK_WIDTH = 80;

/**
 * A hairline rule led by a short gradient accent, echoing the brand gradient
 * while keeping the divider visually quiet.
 */
const HeaderRule = ({ width }: { width: number }) => {
  const totalWidth =
    Number.isFinite(width) && width > 0
      ? Math.floor(width)
      : RULE_FALLBACK_WIDTH;
  const accentWidth = Math.min(RULE_ACCENT_WIDTH, totalWidth);
  const restWidth = totalWidth - accentWidth;

  return (
    <Box flexDirection="row" width="100%">
      <ThemedGradient>{'─'.repeat(accentWidth)}</ThemedGradient>
      {restWidth > 0 && (
        <Text color={theme.border.default} dimColor>
          {'─'.repeat(restWidth)}
        </Text>
      )}
    </Box>
  );
};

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
  const contentWidth = mainAreaWidth || terminalWidth || RULE_FALLBACK_WIDTH;
  const hasSidebar = (sidebarWidth ?? 0) > 0;

  const { bannerText } = useBanner(bannerData);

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

  const status: HeaderStatus | null = providerSummary
    ? {
        icon: providerSummary.isWarning ? 'warning' : 'active',
        color: providerSummary.isWarning
          ? theme.status.warning
          : theme.status.success,
        label: providerSummary.label,
        emphasize: providerSummary.isWarning,
      }
    : loggedOut
      ? {
          icon: 'pending',
          color: theme.status.warning,
          label: 'Not configured',
          emphasize: true,
        }
      : null;

  const statusNode =
    shouldShowProviderStatus && status ? (
      <Box
        flexDirection="row"
        alignItems="center"
        flexShrink={1}
        marginLeft={isNarrow ? 0 : 2}
        marginTop={isNarrow ? 1 : 0}
      >
        <Icon name={status.icon} color={status.color} trailingSpace />
        <Text
          color={status.emphasize ? status.color : theme.text.secondary}
          wrap="truncate-end"
        >
          {status.label}
        </Text>
      </Box>
    ) : null;

  const hasBannerBelow = Boolean(bannerVisible && bannerText);

  return (
    <Box flexDirection="column" width="100%">
      {showHeader && (
        <Box
          flexDirection="column"
          width="100%"
          marginBottom={showDetails && !hasBannerBelow ? 1 : 0}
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
              <Text color={theme.ui.comment}> v{version}</Text>
              {updateInfo?.isUpdating && (
                <Box marginLeft={2} flexDirection="row" alignItems="center">
                  <Text color={theme.ui.active}>
                    <CliSpinner altText="Updating" /> Updating
                  </Text>
                </Box>
              )}
            </Box>
            {statusNode}
          </Box>
          {showDetails && <HeaderRule width={contentWidth} />}
        </Box>
      )}

      {bannerVisible && bannerText && (
        <Banner
          width={contentWidth}
          bannerText={bannerText}
          isWarning={bannerData.warningText !== ''}
        />
      )}
    </Box>
  );
};
