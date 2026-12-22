import { isAppleTerminal } from '@m31a/core';

/**
 * Quadrant-block mark rasterized directly from assets/M31A_icon.svg.
 */
export const DEFAULT_MASCOT_ICON = `███▙      ▟██▚
████▙    ▟█▛▄█
███▜█▙ ▗██▘▝▀█
███ ▜█▙███▛▚██
███  ▜███▀ ███
███   ▜▛   ███`;

/**
 * Half-block variant of assets/M31A_icon.svg for Apple Terminal.app line-height spacing.
 */
export const MAC_TERMINAL_MASCOT_ICON = `████▄        ████
██████      ███▀▄█
███████   ▄███ ███
████▀███▄▄███▄▄ ▄█
████ ▀███████▀▄███
████   ████▀  ████
████    ▀▀    ████`;

export function getMascotIcon(): string {
  return isAppleTerminal() ? MAC_TERMINAL_MASCOT_ICON : DEFAULT_MASCOT_ICON;
}

export const shortAsciiLogo = `
█████▙          ▟███▛▘
██████▙        ▟███▀▗█
███████▙     ▗███▛▘▟██
████████▙▖  ▗███▀ ▀▀▀█
████▌▝████▖▗███▙▄▄ ▗▟█
████▌ ▝█████████▛▚▟███
████▌  ▝███████▘ ▐████
████▌    ▜███▀   ▐████
████▌     ▜▛     ▐████
`;

export const longAsciiLogo = `
█████▙          ▟███▛▘   ▐████████████   ▗▟█████
██████▙       ▗▟███▀▗█   ▐████████████  ▗███████
███████▙     ▗███▛▘▟██         ▄████▛      ▐████
████████▙▖  ▗███▀ ▀▀▀█       ▄████▛▘       ▐████
████▌▝████▖▗███▙▄▄ ▗██       ███████▙▖     ▐████
████▌ ▝█████████▛▚▟███       ▀▀▀▀▀████     ▐████
████▌  ▝██████▛▘ ▐████            ████     ▐████
████▌    ▜███▀   ▐████   ▐████████████     ▐████
████▌     ▜▛     ▐████   ▐██████████▀      ▐████
`;

export const tinyAsciiLogo = `
███▙      ▟██▚
████▙    ▟█▛▄█
███▜█▙ ▗██▘▝▀█
███ ▜█▙███▛▚██
███  ▜███▀ ███
███   ▜▛   ███
`;

export const shortAsciiLogoCompactText = `
▟█▙▄▟█▙ ▀▀▜▖▗▜ ▗▟▀▙
██▀█▀██ ▀▄█▌ ▐ ████
▜█   █▛ ▄▄█▌▄▟▄█▌▐█
`;

export const longAsciiLogoCompactText = `
▟██▖▗██▙ ▗▀▀▀▜▖ ▗█▙  ▗▟█▀█▙ 
█▌▝█▟▘▐█    ▄█▘  ▐█  █▌  ▐█ 
█▌ ▝▘ ▐█ ▗  ▝█▖  ▐█  ██████ 
▀▘    ▝▀ ▝▀▀▀▘  ▝▀▀▘ ▀▘  ▝▀ 
`;

export const tinyAsciiLogoCompactText = `███▙      ▟██▚
████▙    ▟█▛▄█
███▜█▙ ▗██▘▝▀█
███ ▜█▙███▛▚██
███  ▜███▀ ███
███   ▜▛   ███`;
