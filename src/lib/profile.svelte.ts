/**
 * Profile state (name, username, avatar) — used by the topbar and settings.
 */

import { api, cached, TTL, type Profile } from "$lib/api";
import { personName } from "$lib/format";

let profile = $state<Profile | null>(null);
let loading = $state(false);

/**
 * Repairs a display name the site failed to build.
 *
 * `fullname` normally comes straight from Moodle, but the site sometimes answers
 * with the raw `[[fullnamedisplay]]` placeholder instead (see `personName`).
 * `firstname` and `lastname` survive either way, so the name is rebuilt from
 * them rather than shown as a tag or blanked out.
 */
function repair(p: Profile): Profile {
  const fullname =
    personName(p.fullname) || personName([p.firstname, p.lastname].filter(Boolean).join(" "));
  return fullname === p.fullname ? p : { ...p, fullname };
}

export const profileStore = {
  get data() {
    return profile;
  },
  get loading() {
    return loading;
  },

  /** Loads from cache instantly, refreshes in the background. */
  async load(force = false) {
    loading = true;
    try {
      const data = await cached<Profile>({
        key: "profile",
        ttl: TTL.profile,
        force,
        label: "Loading profile…",
        // A placeholder name is worth a refetch: the profile cache lives a day,
        // and one bad answer would otherwise greet the user with a raw tag until
        // tomorrow. The fetcher repairs before writing, so the refetch also
        // heals the stored copy.
        accept: (d) => personName(d.fullname) !== "",
        fetcher: async () => repair(await api.profile()),
        onUpdate: (d) => (profile = repair(d)),
      });
      profile = repair(data);
    } finally {
      loading = false;
    }
  },

  clear() {
    profile = null;
  },
};

/** Initials for the avatar fallback, e.g. "Syamil Hafizh" → "SH". */
export function initials(name?: string): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
