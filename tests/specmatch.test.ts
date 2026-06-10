import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SPEC_PATTERNS,
  isSpecFile,
  matchSpecFiles,
  looksDocLike,
} from '../src/specmatch.js';

describe('specmatch module', () => {
  describe('DEFAULT_SPEC_PATTERNS', () => {
    it('contains spec.md', () => {
      expect(DEFAULT_SPEC_PATTERNS).toContain('spec.md');
    });

    it('contains specs/**/*.md', () => {
      expect(DEFAULT_SPEC_PATTERNS).toContain('specs/**/*.md');
    });

    it('contains docs/**/specs/**/*.md', () => {
      expect(DEFAULT_SPEC_PATTERNS).toContain('docs/**/specs/**/*.md');
    });

    it('contains docs/**/plans/**/*.md', () => {
      expect(DEFAULT_SPEC_PATTERNS).toContain('docs/**/plans/**/*.md');
    });
  });

  describe('isSpecFile', () => {
    it('matches spec.md at root', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'spec.md')).toBe(true);
    });

    it('matches nested file under docs/**/specs/**/*.md', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'docs/superpowers/specs/module.md')).toBe(true);
    });

    it('matches nested file under docs/**/plans/**/*.md', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'docs/superpowers/plans/2026-06-10-plan.md')).toBe(true);
    });

    it('matches file under specs/**/*.md', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'specs/a/b.md')).toBe(true);
      // ** matches ZERO directories too — pin the picomatch quirk explicitly
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'specs/a.md')).toBe(true);
    });

    it('matches deeply nested specs/**/*.md', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'specs/a/b/c.md')).toBe(true);
    });

    it('does NOT match src/app.md', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'src/app.md')).toBe(false);
    });

    it('does NOT match src/index.ts', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'src/index.ts')).toBe(false);
    });

    it('does NOT match dotfile directory (dot: false)', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, '.hidden/specs/x.md')).toBe(false);
    });

    it('does NOT match dotfile dir inside path', () => {
      expect(isSpecFile(DEFAULT_SPEC_PATTERNS, 'docs/.hidden/specs/x.md')).toBe(false);
    });

    it('respects custom patterns', () => {
      expect(isSpecFile(['custom/**/*.md'], 'custom/a/b.md')).toBe(true);
      expect(isSpecFile(['custom/**/*.md'], 'spec.md')).toBe(false);
    });
  });

  describe('matchSpecFiles', () => {
    it('returns matching files only', () => {
      const files = [
        'spec.md',
        'src/app.ts',
        'docs/superpowers/specs/module.md',
        'README.md',
        '.hidden/specs/x.md',
      ];
      const result = matchSpecFiles(DEFAULT_SPEC_PATTERNS, files);
      expect(result).toContain('spec.md');
      expect(result).toContain('docs/superpowers/specs/module.md');
      expect(result).not.toContain('src/app.ts');
      expect(result).not.toContain('README.md');
      expect(result).not.toContain('.hidden/specs/x.md');
    });

    it('returns empty array when no files match', () => {
      expect(matchSpecFiles(DEFAULT_SPEC_PATTERNS, ['src/a.ts', 'src/b.ts'])).toEqual([]);
    });

    it('returns empty array for empty input', () => {
      expect(matchSpecFiles(DEFAULT_SPEC_PATTERNS, [])).toEqual([]);
    });
  });

  describe('looksDocLike', () => {
    it('true for notes/plan.md (basename "plan" matches /plan/i)', () => {
      expect(looksDocLike('notes/plan.md')).toBe(true);
    });

    it('true for notes/PLAN.md (case insensitive)', () => {
      expect(looksDocLike('notes/PLAN.md')).toBe(true);
    });

    it('true for src/planner.md (basename "planner" contains "plan")', () => {
      expect(looksDocLike('src/planner.md')).toBe(true);
    });

    it('true for notes/my-spec.md', () => {
      expect(looksDocLike('notes/my-spec.md')).toBe(true);
    });

    it('true for notes/specification.md', () => {
      expect(looksDocLike('notes/specification.md')).toBe(true);
    });

    it('false for src/code.ts (not .md)', () => {
      expect(looksDocLike('src/code.ts')).toBe(false);
    });

    it('false for src/README.md (basename "README" does not match /spec|plan/i)', () => {
      expect(looksDocLike('src/README.md')).toBe(false);
    });

    it('false for src/index.md (no spec/plan in basename)', () => {
      expect(looksDocLike('src/index.md')).toBe(false);
    });
  });
});
