import { SESSION_REVALIDATING } from "@/lib/auth/session-events";
import type { PostHog, SessionRecordingRemoteConfig } from "posthog-js";
import type rrwebRecord from "posthog-js/dist/posthog-recorder";
import { getVerifiedMeasurementEpoch } from "./client";
import { configuredMeasurement, isApprovedMeasurementHostname } from "./host-gate";
import {
  MEASUREMENT_REVOKED,
  withdrawalKey,
  withdrawalPending,
} from "./preference-marker";
import { filterReplaySnapshot, sanitizeReplayRecord } from "./replay-record";
import { readReplayLayout } from "./replay-layout";

const rootSelector = "[data-checkout-replay-root]";
const paymentStarted = new WeakSet<Element>();
const replayBlocked = [
  "[data-checkout-replay-block]",
  "head",
  "script",
  "style",
  "link",
  "meta",
  "base",
  "template",
  "noscript",
  "iframe",
  "frame",
  "object",
  "embed",
  "img",
  "picture",
  "svg",
  "math",
  "audio",
  "video",
  "canvas",
  // Leave the checkout and its ancestor chain visible to rrweb. Block other document branches.
  `body *:not(${rootSelector}, ${rootSelector} *, :has(${rootSelector}))`,
].join(", ");

let stopRecording: (() => void) | undefined;

function replayEnabled() {
  try {
    return process.env.NEXT_PUBLIC_POSTHOG_REPLAY_ENABLED === "true";
  } catch {
    // Standalone browser consumers may have no build-time environment shim.
    return false;
  }
}

export function stopCheckoutReplayForPayment() {
  if (!replayEnabled()) return;
  const root = document.querySelector(rootSelector);
  if (root) paymentStarted.add(root);
  stopRecording?.();
}

function replaySettings(response: unknown): SessionRecordingRemoteConfig | null {
  if (!response || typeof response !== "object" || !("sessionRecording" in response))
    return null;
  const settings = response.sessionRecording;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  const remote = settings as Record<string, unknown>;
  // A project with additional recording restrictions needs a compatible setup.
  // Don't replace provider-side URL/event/flag rules with unconditional recording.
  const hasRules = ["urlTriggers", "urlBlocklist", "eventTriggers", "triggerGroups"].some(
    (key) => {
      const rules = remote[key] ?? [];
      return !Array.isArray(rules) || rules.length !== 0;
    },
  );
  if (
    hasRules ||
    remote.linkedFlag ||
    remote.enabled === false ||
    (remote.endpoint ?? "/s/") !== "/s/"
  )
    return null;
  const sampleRate = remote.sampleRate ?? null;
  const minimumDurationMilliseconds = remote.minimumDurationMilliseconds ?? undefined;
  if (
    sampleRate !== null &&
    (typeof sampleRate !== "string" || !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(sampleRate))
  )
    return null;
  if (
    minimumDurationMilliseconds !== undefined &&
    (typeof minimumDurationMilliseconds !== "number" ||
      !Number.isSafeInteger(minimumDurationMilliseconds) ||
      minimumDurationMilliseconds < 0)
  )
    return null;
  return {
    endpoint: "/s/",
    sampleRate,
    minimumDurationMilliseconds,
  };
}

type ReplayGlobals = Window & {
  navigation?: EventTarget;
  __PosthogExtensions__?: { rrweb?: { record: typeof rrwebRecord } };
};

export function beginCheckoutReplay(receiptId: string, authIsCurrent: () => boolean) {
  if (!replayEnabled()) return;
  const config = configuredMeasurement();
  const root = document.querySelector<HTMLElement>(rootSelector);
  const paymentDialog = document.querySelector<HTMLDialogElement>(
    "dialog[data-checkout-replay-block]",
  );
  const checkoutUrl = window.location.origin + "/checkout";
  const epoch = getVerifiedMeasurementEpoch(receiptId);
  if (!root || !config || epoch === null) return;
  const { host, projectKey } = config;

  const abort = new AbortController();
  const permitted = () =>
    !abort.signal.aborted &&
    root.isConnected &&
    !root.hidden &&
    !paymentDialog?.open &&
    !paymentStarted.has(root) &&
    window.location.href === checkoutUrl &&
    isApprovedMeasurementHostname(window.location.hostname, config.environment) &&
    !withdrawalPending() &&
    authIsCurrent() &&
    getVerifiedMeasurementEpoch(receiptId) === epoch;
  if (!permitted()) return;
  stopRecording?.();

  const replayWindow = window as ReplayGlobals;
  let sdk: PostHog | undefined;
  let restoreRecorder: (() => void) | undefined;
  let layoutRefresh: number | undefined;
  function stop() {
    if (abort.signal.aborted) return;
    abort.abort();
    window.clearTimeout(layoutRefresh);
    if (stopRecording === stop) stopRecording = undefined;
    try {
      sdk?.sessionRecording?.dispose({ discardBufferedEvents: true });
      if (sdk?.__loaded) void sdk.shutdown().catch(() => {});
    } catch {
      // The sending and recording gates have already closed.
    } finally {
      restoreRecorder?.();
    }
  }
  stopRecording = stop;
  const stopIfOutOfScope = () => {
    if (!permitted()) stop();
  };
  const options = { signal: abort.signal };
  window.addEventListener(MEASUREMENT_REVOKED, stop, options);
  window.addEventListener(SESSION_REVALIDATING, stop, options);
  window.addEventListener("pagehide", stop, options);
  window.addEventListener("popstate", stopIfOutOfScope, options);
  window.addEventListener("hashchange", stopIfOutOfScope, options);
  window.addEventListener(
    "storage",
    (event) => {
      if (event.key === withdrawalKey || event.key === null) stopIfOutOfScope();
    },
    options,
  );
  replayWindow.navigation?.addEventListener(
    "navigate",
    (event) => {
      const transition = event as Event & { destination?: { url: string } };
      if (transition.destination?.url !== checkoutUrl) stop();
    },
    options,
  );
  if (!replayWindow.navigation) {
    // History writes emit no popstate for the current document. Keep older browsers
    // fenced across same-path query changes, including transient provider parameters.
    const history = window.history;
    const { pushState, replaceState } = history;
    const push: History["pushState"] = function (this: History, ...args) {
      pushState.apply(this, args);
      stopIfOutOfScope();
    };
    const replace: History["replaceState"] = function (this: History, ...args) {
      replaceState.apply(this, args);
      stopIfOutOfScope();
    };
    history.pushState = push;
    history.replaceState = replace;
    abort.signal.addEventListener(
      "abort",
      () => {
        if (history.pushState === push) history.pushState = pushState;
        if (history.replaceState === replace) history.replaceState = replaceState;
      },
      { once: true },
    );
  }

  async function start() {
    const assets = host.replace(".i.posthog.com", "-assets.i.posthog.com");
    const fetchOptions = {
      signal: abort.signal,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      keepalive: false,
    } as const;
    // Load only the approved regional JSON resource. Applying only its replay settings
    // keeps remote flags, scripts, logging and network extensions outside this instance.
    const result = await fetch(`${assets}/array/${projectKey}/config`, {
      ...fetchOptions,
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
    });
    const remote = result.ok ? replaySettings(await result.json()) : null;
    if (!remote || !permitted()) return stop();
    const { PostHog } = await import("posthog-js/no-external");
    if (!permitted()) return stop();
    await import("posthog-js/dist/posthog-recorder");
    if (!permitted()) return stop();

    const integration = replayWindow.__PosthogExtensions__?.rrweb;
    const original = integration?.record;
    if (!integration || !original || typeof original.addCustomEvent !== "function")
      return stop();
    // The pinned bundled recorder registers rrweb on the SDK's extension object. Gate
    // emits there so unsupported or unredacted records never reach its pending buffer.
    const guardedRecorder: typeof rrwebRecord = Object.assign(
      (settings: Parameters<typeof rrwebRecord>[0]) => {
        if (!permitted() || !settings?.emit) return;
        const emit = settings.emit;
        return original({
          ...settings,
          emit: (record, fullSnapshot) => {
            if (!permitted()) return;
            const safe = sanitizeReplayRecord(record, checkoutUrl, (id) => {
              const node = original.mirror.getNode(id);
              return node instanceof HTMLElement ? readReplayLayout(node) : undefined;
            });
            if (safe) emit(safe as Parameters<typeof emit>[0], fullSnapshot);
            if (safe?.type === 3 && "source" in safe.data && safe.data.source === 4) {
              // Computed CSS resolves viewport-dependent tracks. Re-project them after resizing.
              window.clearTimeout(layoutRefresh);
              layoutRefresh = window.setTimeout(() => {
                if (permitted()) original.takeFullSnapshot();
              }, 120);
            }
          },
        });
      },
      original,
    );
    integration.record = guardedRecorder;
    restoreRecorder = () => {
      if (integration.record === guardedRecorder) integration.record = original;
    };

    const distinctId = crypto.randomUUID();
    const snapshotUrl = host + "/s/";
    sdk = new PostHog();
    sdk.init(projectKey, {
      api_host: host,
      api_transport: "fetch",
      disable_beacon: true,
      fetch_options: fetchOptions,
      request_batching: false,
      rewriteRequestPath(url) {
        if (!permitted() || url.href !== snapshotUrl)
          throw new Error("Request outside checkout replay");
        return url;
      },
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_dead_clicks: false,
      capture_exceptions: false,
      capture_heatmaps: false,
      capture_performance: false,
      rageclick: false,
      disableDeviceModel: true,
      disable_session_recording: true,
      disable_surveys: true,
      disable_web_experiments: true,
      disable_product_tours: true,
      disable_conversations: true,
      disable_external_dependency_loading: true,
      enable_recording_console_log: false,
      advanced_disable_flags: true,
      advanced_disable_feature_flags: true,
      advanced_disable_feature_flags_on_first_load: true,
      save_referrer: false,
      save_campaign_params: false,
      disable_capture_url_hashes: true,
      person_profiles: "never",
      persistence: "memory",
      persistence_name: "sole_checkout_replay_" + distinctId,
      consent_persistence_name: "sole_checkout_replay_consent_" + distinctId,
      disable_persistence: true,
      cross_subdomain_cookie: false,
      bootstrap: { distinctID: distinctId },
      get_current_url: () => checkoutUrl,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: "*",
        maskAllElementAttributes: true,
        blockSelector: replayBlocked,
        slimDOMOptions: "all",
        inlineStylesheet: false,
        attributeFilter: ["class", "style", "hidden", "inert", "open"],
        recordCrossOriginIframes: false,
        captureCanvas: { recordCanvas: false },
        captureJsonLd: false,
        recordHeaders: false,
        recordBody: false,
        compress_events: false,
        // The SDK passes only a name for document metadata, and additional fields
        // for captured network records. No request, timing or raw URL is emitted.
        maskCapturedNetworkRequestFn: (request) =>
          Object.keys(request).length === 1 && typeof request.name === "string"
            ? { name: checkoutUrl, startTime: 0, duration: 0, entryType: "" }
            : null,
      },
      before_send: (event) =>
        permitted()
          ? filterReplaySnapshot(event, { projectKey, distinctId, checkoutUrl })
          : null,
    });
    if (!permitted() || !sdk.sessionRecording) return stop();
    sdk.sessionRecording.onRemoteConfig({
      ok: true,
      config: {
        sessionRecording: remote,
        supportedCompression: [],
        toolbarParams: {},
        toolbarVersion: "toolbar",
        isAuthenticated: false,
        siteApps: [],
      },
    });
    if (!permitted()) return stop();
    sdk.startSessionRecording();
  }
  void start().catch(stop);
  return stop;
}
