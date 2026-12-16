/* Al Ahsan Namaz Portal service worker: Web Push + notification clicks. Scope: /namaz
 * Works the same in the browser and in the installed app (PWA): the server sends the
 * push, so reminders arrive even when the app is closed. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const toBn = (s) => String(s || "").replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data && event.data.text() }; }
  const title = data.title || "Al Ahsan Namaz Portal";
  // Tell an open portal window right away, so it shows the pop-up (and plays the adhan) without waiting.
  const tellWindows = self.clients.matchAll({ type: "window", includeUncontrolled: true })
    .then((all) => all.forEach((c) => c.postMessage({ type: "namaz-push", adhan: Boolean(data.adhan), attendance: Boolean(data.attendance), url: data.url || "/namaz" })))
    .catch(() => {});
  event.waitUntil(Promise.all([tellWindows, self.registration.showNotification(title, {
    // Brand line (and "২/৫" for repeated reminders) under the message text.
    body: [data.body || "", [data.brand, typeof data.step === "string" ? toBn(data.step) : ""].filter(Boolean).join(" · ")].filter(Boolean).join("\n"),
    icon: "/namaz-icon-192.png",
    badge: "/namaz-icon-192.png",
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    requireInteraction: Boolean(data.requireInteraction),
    vibrate: Array.isArray(data.vibrate) ? data.vibrate : undefined,
    silent: false,
    actions: Array.isArray(data.actions) ? data.actions.slice(0, 2) : undefined,
    data: {
      url: data.url || "/namaz", respond: data.respond || null,
      // Admin-rule messages: button links ("আজান শুনুন", custom links) and one-tap answers ("পড়েছি", "পরে মনে করান").
      links: data.links || null, respond_url: data.respond_url || null, respond_map: data.respond_map || null,
    },
  })]));
});

const openUrl = async (target) => {
  const url = new URL(target || "/namaz", self.location.origin).href;
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const c of all) {
    if (c.url.startsWith(self.location.origin + "/namaz") && "focus" in c) { c.navigate(url); return c.focus(); }
  }
  return self.clients.openWindow(url);
};

self.addEventListener("notificationclick", (event) => {
  const n = event.notification;
  const data = n.data || {};
  n.close();
  // Admin-rule buttons that open a page ("আজান শুনুন" opens the portal and plays the adhan).
  if (event.action && data.links && data.links[event.action]) {
    event.waitUntil(openUrl(data.links[event.action]));
    return;
  }
  // Admin-rule one-tap answers: "পড়েছি" marks the prayer in the tracker, "পড়ে নিব" starts the
  // follow-ups, "পরে মনে করান" snoozes, "ইফতার করেছি" stops the day's Iftar messages.
  if (event.action && data.respond_url && data.respond_map && data.respond_map[event.action]) {
    event.waitUntil((async () => {
      try {
        const res = await fetch(data.respond_url, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data.respond_map[event.action]),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || !out.ok) throw new Error(String(res.status));
        const head = { prayed: "আলহামদুলিল্লাহ", done: "আলহামদুলিল্লাহ", att_prayed: "আলহামদুলিল্লাহ হাজিরা সংরক্ষিত", att_jamaat: "আলহামদুলিল্লাহ, জামাতে হাজিরা সংরক্ষিত", att_alone: "আলহামদুলিল্লাহ হাজিরা সংরক্ষিত", att_not_prayed: "হাজিরা সংরক্ষিত — সময় থাকতে পড়ে নিন", att_qada: "কাজা আদায়ের হাজিরা সংরক্ষিত" }[event.action] || "ঠিক আছে";
        await self.registration.showNotification(head, {
          body: out.message || "", icon: "/namaz-icon-192.png", badge: "/namaz-icon-192.png", tag: n.tag || undefined,
        });
      } catch {
        await openUrl(data.url);
      }
    })());
    return;
  }
  // Jamaat reminder action buttons ("preparing" / "going" / "later"): answer without opening the app.
  if (event.action && data.respond && data.respond.url) {
    event.waitUntil((async () => {
      try {
        const res = await fetch(data.respond.url, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...data.respond.body, r: event.action }),
        });
        if (!res.ok) throw new Error(String(res.status));
        const bn = !/^en/i.test(self.navigator.language || "");
        const msg = {
          going: [bn ? "জাযাকাল্লাহু খাইরান" : "JazakAllahu khairan", bn ? "ট্র্যাকারে জামাতে নামাজ হিসেবে লেখা হয়েছে।" : "Marked as prayed in jamaat in your tracker."],
          preparing: [bn ? "মাশাআল্লাহ, জামাতে দেখা হবে" : "MashaAllah, see you at the jamaat", bn ? "আর বারবার মনে করাব না; জামাত শুরুর সময় একবার জানাব।" : "No more repeats; we'll call once when the jamaat starts."],
          later: [bn ? "ঠিক আছে, পরে পড়ে নিতে ভুলবেন না" : "OK, don't forget to pray", bn ? "পড়ার পর ট্র্যাকারে চিহ্ন দিন।" : "Mark it in your tracker after you pray."],
        }[event.action] || [bn ? "ধন্যবাদ" : "Thank you", ""];
        await self.registration.showNotification(msg[0], {
          body: msg[1],
          icon: "/namaz-icon-192.png", badge: "/namaz-icon-192.png", tag: n.tag || undefined,
        });
      } catch {
        await openUrl(data.url); // fall back to the answer page in the app
      }
    })());
    return;
  }
  event.waitUntil(openUrl(data.url));
});

// When the browser rotates the subscription, the portal re-subscribes on next visit.
self.addEventListener("pushsubscriptionchange", () => {});
