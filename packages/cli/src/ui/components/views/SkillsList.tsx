import type React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../../semantic-colors.js';
import { type SkillDefinition } from '../../types.js';
import { SKILLS_DOCS_URL } from '../../constants.js';

interface SkillsListProps {
  skills: ReadonlyArray<SkillDefinition & { matchesProject?: boolean }>;
  showDescriptions: boolean;
}

export const SkillsList: React.FC<SkillsListProps> = ({
  skills,
  showDescriptions,
}) => {
  const sortSkills = (a: SkillDefinition, b: SkillDefinition) => {
    if (a.isBuiltin === b.isBuiltin) {
      return a.name.localeCompare(b.name);
    }
    return a.isBuiltin ? 1 : -1;
  };

  const enabledSkills = skills.filter((s) => !s.disabled).sort(sortSkills);

  const disabledSkills = skills.filter((s) => s.disabled).sort(sortSkills);

  const renderSkill = (
    skill: SkillDefinition & { matchesProject?: boolean },
  ) => (
    <Box key={skill.name} flexDirection="row">
      <Text color={theme.text.primary}>{'  '}- </Text>
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Text
            bold
            color={skill.disabled ? theme.text.secondary : theme.text.link}
          >
            {skill.name}
          </Text>
          {skill.isBuiltin && (
            <Text color={theme.text.secondary}>{' [Built-in]'}</Text>
          )}
          {skill.matchesProject && (
            <Text color={theme.text.link}>{' [Matches project]'}</Text>
          )}
        </Box>
        {showDescriptions && skill.description && (
          <Box marginLeft={2}>
            <Text
              color={skill.disabled ? theme.text.secondary : theme.text.primary}
            >
              {skill.description}
            </Text>
          </Box>
        )}
      </Box>
    </Box>
  );

  // When both kinds are present, sub-group so bundled skills stay
  // visually distinct from user/workspace skills (#192).
  const renderGrouped = (group: SkillDefinition[]) => {
    const userSkills = group.filter((s) => !s.isBuiltin);
    const builtinSkills = group.filter((s) => s.isBuiltin);
    if (userSkills.length === 0 || builtinSkills.length === 0) {
      return group.map(renderSkill);
    }
    return (
      <Box flexDirection="column">
        <Text color={theme.text.secondary}>User / Workspace Skills:</Text>
        {userSkills.map(renderSkill)}
        <Box height={1} />
        <Text color={theme.text.secondary}>Built-in Skills:</Text>
        {builtinSkills.map(renderSkill)}
      </Box>
    );
  };

  return (
    <Box flexDirection="column" marginBottom={1}>
      {enabledSkills.length > 0 && (
        <Box flexDirection="column">
          <Text bold color={theme.text.primary}>
            Available Agent Skills:
          </Text>
          <Box height={1} />
          {renderGrouped(enabledSkills)}
        </Box>
      )}

      {enabledSkills.length > 0 && disabledSkills.length > 0 && (
        <Box marginY={1}>
          <Text color={theme.text.secondary}>{'-'.repeat(20)}</Text>
        </Box>
      )}

      {disabledSkills.length > 0 && (
        <Box flexDirection="column">
          <Text bold color={theme.text.secondary}>
            Disabled Skills:
          </Text>
          <Box height={1} />
          {renderGrouped(disabledSkills)}
        </Box>
      )}

      {skills.length === 0 && (
        <Box flexDirection="column">
          <Text color={theme.text.primary}>No skills available.</Text>
          <Box flexDirection="row">
            <Text color={theme.text.primary}>Learn how to add skills: </Text>
            <Text color={theme.text.link}>{SKILLS_DOCS_URL}</Text>
          </Box>
        </Box>
      )}
    </Box>
  );
};
