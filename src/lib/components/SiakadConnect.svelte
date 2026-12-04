<script lang="ts">
  /**
   * The one place that asks the student to connect SIAKAD.
   *
   * Four pages read SIAKAD data, so the sign-in act has to look and behave the
   * same on all of them. Each page keeps its own copy of the data; only this
   * card is shared. It renders nothing once the session is live, which lets a
   * page write `{#if siakad.loggedIn}…{:else}<SiakadConnect/>{/if}`.
   */
  import { siakad, needsLogin } from "$lib/siakad.svelte";
  import { isTauri } from "$lib/api";
  import Button from "$lib/components/Button.svelte";
  import Icon from "$lib/components/Icon.svelte";

  let {
    title = "Connect SIAKAD",
    message = "LeADS opens the official OneUPNVJ portal. You sign in there; the session lasts one hour.",
    onconnected,
  }: { title?: string; message?: string; onconnected?: () => void } = $props();

  let loginError = $state("");

  async function signIn() {
    loginError = "";
    try {
      const ok = await siakad.login();
      if (ok) onconnected?.();
      else loginError = "Sign-in was not completed.";
    } catch (e) {
      loginError = needsLogin(e)
        ? "The portal closed the session before it was captured."
        : String(e);
    }
  }
</script>

<div class="gate">
  <span class="ic"><Icon name="book" size={18} /></span>
  <div class="body">
    <p class="t">{title}</p>
    {#if !isTauri()}
      <p class="m">SIAKAD is only available in the desktop app.</p>
    {:else}
      <p class="m">{message}</p>
      {#if loginError}<p class="err">{loginError}</p>{/if}
    {/if}
  </div>
  {#if isTauri()}
    <Button variant="ghost" size="sm" onclick={signIn} disabled={siakad.waiting}>
      <Icon name="external" size={13} />
      {siakad.waiting ? "Waiting for sign-in…" : "Sign in"}
    </Button>
  {/if}
</div>

<style>
  .gate {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border: 1px dashed var(--border);
    border-radius: var(--r-lg);
    background: color-mix(in srgb, var(--panel) 55%, transparent);
  }
  .ic {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    flex: none;
    border-radius: var(--r-md);
    background: var(--panel-2);
    color: var(--faint);
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  .t {
    margin: 0;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-strong);
  }
  .m {
    margin: 2px 0 0;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--muted);
  }
  .err {
    margin: 4px 0 0;
    font-size: 12.5px;
    color: var(--danger);
  }
</style>
