<script lang="ts">
	import { goto } from '$app/navigation';
	import { app } from '#lib/state.svelte.ts';
	import { auth } from '#lib/auth.svelte.ts';
	import { ngn } from '#lib/format.ts';

	let name = $state('');
	let saved = $state(false);
	let busy = $state(false);
	let referral = $state<any>(null);
	let referralMsg = $state('');
	let payoutBusy = $state(false);

	$effect(() => {
		if (auth.status === 'signedOut') goto('/login?next=/account', { replaceState: true });
	});
	$effect(() => {
		if (auth.viewer && !name) name = auth.viewer.name ?? '';
	});
	$effect(() => {
		if (auth.signedIn) void loadReferral();
	});
	async function loadReferral() {
		try { const r = await fetch('/api/referrals'); if (r.ok) referral = await r.json(); } catch { /* card stays hidden */ }
	}
	async function requestPayout() {
		payoutBusy = true; referralMsg = '';
		try {
			const r = await fetch('/api/referrals/payout', { method: 'POST' });
			const b = await r.json().catch(() => ({}));
			referralMsg = b.ok ? `Payout of ₦${((b.amountKobo ?? 0) / 100).toLocaleString('en-NG')} requested to your E-WIN central wallet.` : (b.error ?? 'Payout could not be requested.');
			if (b.ok) await loadReferral();
		} catch { referralMsg = 'Could not reach the payout endpoint.'; }
		finally { payoutBusy = false; }
	}

	const joined = $derived(auth.viewer ? new Date(auth.viewer.joined).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

	async function saveName(e: SubmitEvent) {
		e.preventDefault();
		await auth.updateName(name);
		saved = true;
		setTimeout(() => (saved = false), 1800);
	}

	async function logOut() {
		busy = true;
		await auth.logOut();
		await goto('/');
	}
</script>

<svelte:head><title>Your account — PuntersEdge</title></svelte:head>

{#if auth.status === 'loading'}
	<p class="py-20 text-center text-haze">Loading your account…</p>
{:else if auth.signedIn}
	<div class="mx-auto grid max-w-2xl gap-5">
		<p class="text-sm text-haze">Account: {auth.viewer?.accountStatus??'active'} · {auth.viewer?.accessKind??'member'}{auth.viewer?.accessExpiresAt?' · Access until '+new Date(auth.viewer.accessExpiresAt).toLocaleString('en-NG'):''}</p>
{#if auth.viewer?.personalProfile}<div class="surface p-4 text-sm"><h2 class="font-bold">Tester profile</h2><p class="mt-2">{auth.viewer.personalProfile.fullName}</p><p>{auth.viewer.personalProfile.whatsapp}</p><p>{auth.viewer.email}</p><p>{auth.viewer.personalProfile.state} / {auth.viewer.personalProfile.lga}</p><p>Date of birth: {auth.viewer.personalProfile.dob} · {auth.viewer.personalProfile.sex}</p></div>{/if}
<a href="/account/security" class="btn-ghost">Authenticator & recovery codes ↗</a>
<a href="/account/privacy" class="btn-ghost">Personal data & privacy requests ↗</a>
<a href="/tester" class="btn-ghost">Tester invitation & profile ↗</a>
<header class="flex items-center gap-4">
			<span class="grid h-16 w-16 place-items-center rounded-full bg-gradient-to-br from-pop to-model font-display text-3xl font-extrabold text-ink" style="animation: pop-in 400ms var(--ease-spring)">{auth.initial}</span>
			<div class="min-w-0">
				<h1 class="truncate text-3xl font-extrabold text-chalk">Hey, {auth.displayName} 👋</h1>
				<p class="truncate text-haze">{auth.viewer?.email}</p>
				<p class="text-sm text-haze">Joined {joined}</p>
			</div>
		</header>

		<section class="grid grid-cols-3 gap-3" aria-label="Your numbers">
			<div class="surface p-4"><p class="text-sm text-haze">🧾 In slip</p><p class="font-display text-2xl font-bold text-chalk">{app.slip.length}</p></div>
			<div class="surface p-4"><p class="text-sm text-haze">💰 Bankroll</p><p class="font-display text-2xl font-bold text-chalk">{ngn(app.settings.bankroll)}</p></div>
			<div class="surface p-4"><p class="text-sm text-haze">🔥 Value bets</p><p class="font-display text-2xl font-bold text-chalk">{app.valueBets.length}</p></div>
		</section>

		<form class="surface grid gap-3 p-5" onsubmit={saveName}>
			<label for="acct-name" class="text-lg font-semibold text-chalk">Display name</label>
			<div class="flex gap-2">
				<div class="field flex-1"><span aria-hidden="true">😎</span><input id="acct-name" bind:value={name} maxlength="40" autocomplete="nickname" /></div>
				<button class="btn-primary shrink-0" type="submit">{saved ? 'Saved ✓' : 'Save'}</button>
			</div>
		</form>

		<section class="surface flex flex-wrap items-center justify-between gap-3 p-5">
			<div>
				<h2 class="text-lg font-semibold text-chalk">Preferences</h2>
				<p class="text-sm text-haze">Bankroll, stake sizing, theme and motion.</p>
			</div>
			<a href="/settings" class="btn-ghost">⚙️ Open settings</a>
		</section>

		{#if referral}
		<section class="surface grid gap-3 p-5" aria-label="Referrals and earnings">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="text-lg font-semibold text-chalk">Referrals &amp; earnings</h2>
				<span class="rounded-full tint-model px-3 py-1 text-xs font-bold text-model">25% lifetime commission</span>
			</div>
			<p class="text-sm text-haze">Share your code — when someone joins through it and pays, you earn 25% of every payment they make, forever.</p>
			<div class="flex flex-wrap items-center gap-2">
				<code class="rounded-lg bg-ink px-3 py-2 font-mono text-sm font-bold text-pop ring-1 ring-line">{referral.code}</code>
				<button type="button" class="btn-ghost" onclick={() => { try { navigator.clipboard.writeText(referral.link); referralMsg = 'Referral link copied.'; } catch { referralMsg = referral.link; } }}>Copy link</button>
			</div>
			<p class="break-all text-xs text-haze">{referral.link}</p>
			<div class="grid grid-cols-3 gap-3 text-center">
				<div class="rounded-lg bg-ink p-3 ring-1 ring-line"><p class="font-display text-lg font-bold text-chalk">{ngn((referral.balanceKobo ?? 0) / 100)}</p><p class="text-xs text-haze">Available</p></div>
				<div class="rounded-lg bg-ink p-3 ring-1 ring-line"><p class="font-display text-lg font-bold text-chalk">{ngn((referral.lifetimeKobo ?? 0) / 100)}</p><p class="text-xs text-haze">Lifetime earned</p></div>
				<div class="rounded-lg bg-ink p-3 ring-1 ring-line"><p class="font-display text-lg font-bold text-chalk">{referral.downlineCount ?? 0}</p><p class="text-xs text-haze">Downline members</p></div>
			</div>
			{#if referral.entries?.length}
			<ul class="space-y-1 text-sm text-haze">
				{#each referral.entries.slice(0, 5) as entry}
					<li class="flex justify-between gap-2"><span>{entry.from}</span><span class="font-semibold text-model">+{ngn(entry.amountKobo / 100)}</span></li>
				{/each}
			</ul>
			{/if}
			<button type="button" class="btn-primary justify-self-start" disabled={payoutBusy || !(referral.balanceKobo >= 100000)} onclick={requestPayout}>{payoutBusy ? 'Requesting…' : 'Pay out to E-WIN wallet (₦1,000 min)'}</button>
			{#if referralMsg}<p class="text-sm text-chalk">{referralMsg}</p>{/if}
		</section>
		{/if}

		<button onclick={logOut} disabled={busy} class="btn-ghost justify-self-start text-loss">🚪 {busy ? 'Logging out…' : 'Log out'}</button>
		{#if auth.mode === 'demo'}
			<p class="text-sm text-haze">🧪 Preview mode: this account exists on this device only.</p>
		{/if}
	</div>
{/if}
