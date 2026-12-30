/**
 * @file One installed skill as the host's skills list route returns it and the admin Skills screen
 * renders it: its tool id, display copy, enabled state and where it came from. Type-only, so the
 * admin package's screen and the host's transport read one declaration.
 */
export interface InstalledSkill<Source = "uploaded" | { githubUrl: string; commit: string }> {
  toolId: string;
  name: string;
  description: string;
  enabled: boolean;
  source: Source;
}

/** One file that differs between the installed copy of a skill and its source. */
export interface SkillFileChange {
  path: string;
  change: "added" | "removed" | "changed";
  /** Unified text diff from the installed copy to the source; absent for a file that is not text. */
  diff?: string;
  binary?: true;
}

/** What checking an installed skill's recorded source found. Applying it names `commit`. */
export interface SkillUpdateCheck {
  updateAvailable: boolean;
  /** The newest commit that changed the skill's folder, on the ref it was installed from. */
  commit: string;
  installedCommit: string;
  /** The installed copy no longer matches what was installed; applying an update replaces it. */
  locallyEdited: boolean;
  changes: SkillFileChange[];
}
