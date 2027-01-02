import { Router } from "express";
import { getDB } from "../config/db.js";

const router = Router();

const MAX_MESSAGE_LENGTH = 600;
const MAX_HISTORY_ITEMS = 8;
const MAX_HISTORY_ITEM_LENGTH = 800;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const GEMINI_TIMEOUT_MS = 15_000;

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

type HistoryItem = {
  role: "user" | "assistant";
  content: string;
};

type PackageRecord = {
  _id: string;
  name: string;
  description: string;
  category: string;
  image: string;
  pricePerPerson: number;
  minGuests: number;
  menuItems: string[];
  additionalInfo: string;
};

type PackageRecommendation = {
  _id: string;
  name: string;
  category: string;
  pricePerPerson: number;
  minGuests: number;
  image: string;
  href: string;
};

function checkRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const entry = rateLimitStore.get(clientKey);

  if (!entry || entry.resetAt <= now) {
    rateLimitStore.set(clientKey, {
      count: 1,
      resetAt: now + RATE_LIMIT_WINDOW_MS,
    });
    return true;
  }

  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }

  entry.count += 1;
  return true;
}

function sanitizeHistory(raw: unknown): HistoryItem[] {
  if (!Array.isArray(raw)) return [];

  const cleaned: HistoryItem[] = [];
  for (const item of raw.slice(-MAX_HISTORY_ITEMS)) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if (
      (role !== "user" && role !== "assistant") ||
      typeof content !== "string" ||
      !content.trim()
    ) {
      continue;
    }
    cleaned.push({
      role,
      content: content.trim().slice(0, MAX_HISTORY_ITEM_LENGTH),
    });
  }

  return cleaned;
}

function formatBDT(amount: number): string {
  return `৳${amount.toLocaleString("en-US")}`;
}

function parseGuestCount(text: string): number | null {
  const patterns = [
    /\b(\d{1,5})\s*(?:guests?|people|persons?|pax|attendees?|members?)\b/i,
    /\bfor\s+(\d{1,5})\b/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const value = Number.parseInt(match[1], 10);
      if (Number.isFinite(value) && value >= 1) {
        return value;
      }
    }
  }
  return null;
}

function pickRecommendedPackages(
  packages: PackageRecord[],
  userMessage: string,
  replyText?: string
): PackageRecommendation[] {
  if (packages.length === 0) return [];

  const combined = `${userMessage}\n${replyText || ""}`.toLowerCase();
  const guestCount = parseGuestCount(userMessage);

  const scored = packages.map((pkg) => {
    let score = 0;
    const nameLower = pkg.name.toLowerCase();
    const categoryLower = pkg.category.toLowerCase();
    const descLower = pkg.description.toLowerCase();
    const menuLower = pkg.menuItems.join(" ").toLowerCase();

    if (replyText && replyText.toLowerCase().includes(nameLower)) {
      score += 10;
    }
    if (userMessage.toLowerCase().includes(nameLower)) {
      score += 8;
    }
    if (combined.includes(categoryLower)) {
      score += 4;
    }

    const keywords = userMessage
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4);

    for (const kw of keywords) {
      if (nameLower.includes(kw)) score += 3;
      if (categoryLower.includes(kw)) score += 2;
      if (menuLower.includes(kw)) score += 2;
      if (descLower.includes(kw)) score += 1;
    }

    if (guestCount !== null) {
      if (guestCount >= pkg.minGuests) {
        score += 3;
      } else {
        score -= 2;
      }
    }

    return { pkg, score };
  });

  scored.sort((a, b) => b.score - a.score || a.pkg.pricePerPerson - b.pkg.pricePerPerson);

  const positives = scored.filter((item) => item.score > 0);
  const chosen = positives.length > 0 ? positives.slice(0, 3) : scored.slice(0, 3);

  return chosen.map(({ pkg }) => ({
    _id: pkg._id,
    name: pkg.name,
    category: pkg.category,
    pricePerPerson: pkg.pricePerPerson,
    minGuests: pkg.minGuests,
    image: pkg.image,
    href: `/packages/${pkg._id}`,
  }));
}

function buildFallbackReply(
  packages: PackageRecord[],
  message: string
): { reply: string; recommendedPackages: PackageRecommendation[] } {
  const lower = message.toLowerCase();

  if (
    lower.includes("how") &&
    (lower.includes("book") || lower.includes("order") || lower.includes("pay") || lower.includes("work"))
  ) {
    return {
      reply:
        "Here is how CaterPro booking works:\n" +
        "1. Browse approved packages on the Packages page and open a package to inspect its menu, price per person, and minimum guest count.\n" +
        "2. Sign in or register as a Customer account.\n" +
        "3. Click \"Book This Package\" and submit your event type, date (future date), location, guest count (at least the package minimum), contact number, and any special requirements.\n" +
        "4. The backend calculates the exact total (price per person × guest count). Your booking starts as Pending with payment Pending.\n" +
        "5. You can cancel only Pending bookings from My Bookings. Once the catering manager accepts and completes the event (Confirmed → Preparation → In Progress → Completed), payment becomes available via verified Stripe checkout.",
      recommendedPackages: packages.slice(0, 3).map((pkg) => ({
        _id: pkg._id,
        name: pkg.name,
        category: pkg.category,
        pricePerPerson: pkg.pricePerPerson,
        minGuests: pkg.minGuests,
        image: pkg.image,
        href: `/packages/${pkg._id}`,
      })),
    };
  }

  if (packages.length === 0) {
    return {
      reply:
        "There are currently no active approved catering packages listed in the CaterPro database. Please check back soon once our managers publish new packages.",
      recommendedPackages: [],
    };
  }

  const guestCount = parseGuestCount(message);
  if (guestCount !== null) {
    const eligible = packages.filter((pkg) => guestCount >= pkg.minGuests);
    if (eligible.length === 0) {
      const lowestMin = Math.min(...packages.map((p) => p.minGuests));
      return {
        reply: `None of our current active packages accept ${guestCount} guests. The lowest minimum guest requirement right now is ${lowestMin} guests. Here are our currently available packages:`,
        recommendedPackages: [...packages]
          .sort((a, b) => a.minGuests - b.minGuests)
          .slice(0, 3)
          .map((pkg) => ({
            _id: pkg._id,
            name: pkg.name,
            category: pkg.category,
            pricePerPerson: pkg.pricePerPerson,
            minGuests: pkg.minGuests,
            image: pkg.image,
            href: `/packages/${pkg._id}`,
          })),
      };
    }

    const top = [...eligible]
      .sort((a, b) => a.pricePerPerson - b.pricePerPerson)
      .slice(0, 3);
    const lines = top.map(
      (pkg) =>
        `• ${pkg.name} (${pkg.category}) — ${formatBDT(pkg.pricePerPerson)}/person, min ${pkg.minGuests} guests. Estimated for ${guestCount} guests: ${formatBDT(pkg.pricePerPerson * guestCount)}.`
    );

    return {
      reply: `For ${guestCount} guests, these active CaterPro packages meet the minimum guest requirement:\n${lines.join("\n")}\n\nOpen any package card below to view full menu items and submit a booking request.`,
      recommendedPackages: top.map((pkg) => ({
        _id: pkg._id,
        name: pkg.name,
        category: pkg.category,
        pricePerPerson: pkg.pricePerPerson,
        minGuests: pkg.minGuests,
        image: pkg.image,
        href: `/packages/${pkg._id}`,
      })),
    };
  }

  if (lower.includes("cheap") || lower.includes("affordable") || lower.includes("budget") || lower.includes("lowest")) {
    const sorted = [...packages].sort((a, b) => a.pricePerPerson - b.pricePerPerson);
    const top = sorted.slice(0, 3);
    const lines = top.map(
      (pkg) =>
        `• ${pkg.name} (${pkg.category}) — ${formatBDT(pkg.pricePerPerson)}/person, min ${pkg.minGuests} guests.`
    );
    return {
      reply: `Our most affordable active packages right now are:\n${lines.join("\n")}`,
      recommendedPackages: top.map((pkg) => ({
        _id: pkg._id,
        name: pkg.name,
        category: pkg.category,
        pricePerPerson: pkg.pricePerPerson,
        minGuests: pkg.minGuests,
        image: pkg.image,
        href: `/packages/${pkg._id}`,
      })),
    };
  }

  if (lower.includes("compar")) {
    const top = pickRecommendedPackages(packages, message);
    const details = top
      .map((rec) => {
        const full = packages.find((p) => p._id === rec._id);
        if (!full) return "";
        const menuPreview =
          full.menuItems.length > 0
            ? full.menuItems.slice(0, 4).join(", ")
            : "Menu details on package page";
        return `• ${full.name} (${full.category}): ${formatBDT(full.pricePerPerson)}/person | Min ${full.minGuests} guests | Menu: ${menuPreview}`;
      })
      .filter(Boolean);
    return {
      reply: `Here is a comparison based on our current CaterPro database:\n${details.join("\n")}`,
      recommendedPackages: top,
    };
  }

  const matched = pickRecommendedPackages(packages, message);
  const lines = matched
    .map((rec) => {
      const full = packages.find((p) => p._id === rec._id);
      if (!full) return "";
      const menuPreview =
        full.menuItems.length > 0
          ? ` | Menu highlights: ${full.menuItems.slice(0, 4).join(", ")}`
          : "";
      return `• ${full.name} (${full.category}) — ${formatBDT(full.pricePerPerson)}/person, min ${full.minGuests} guests${menuPreview}`;
    })
    .filter(Boolean);

  return {
    reply: `Here is what I found in our current live CaterPro catalog (${packages.length} active ${packages.length === 1 ? "package" : "packages"}):\n${lines.join("\n")}\n\nYou can ask about guest counts, menu items, comparisons, or how booking works.`,
    recommendedPackages: matched,
  };
}

function buildSystemInstruction(packages: PackageRecord[]): string {
  const catalogJson = packages.map((pkg) => ({
    id: pkg._id,
    name: pkg.name,
    category: pkg.category,
    pricePerPersonBDT: pkg.pricePerPerson,
    minGuests: pkg.minGuests,
    description: pkg.description,
    menuItems: pkg.menuItems,
    additionalInfo: pkg.additionalInfo || undefined,
    url: `/packages/${pkg._id}`,
  }));

  return [
    "You are the official AI CaterPro Assistant for CaterPro, a catering service management platform.",
    "STRICT GROUNDING RULES:",
    "1. Only use the LIVE CATERPRO PACKAGE CATALOG provided below. NEVER invent package names, prices, discounts, menu items, availability, or manager details.",
    "2. If the catalog is empty or no package matches the user's request, clearly say so without making anything up.",
    "3. Currency is Bangladeshi Taka (BDT, symbol ৳). Always show exact prices and minimum guest counts from the catalog.",
    "4. When recommending for a guest count, check minGuests and calculate exact estimated totals (pricePerPersonBDT * guestCount).",
    "5. Explain CaterPro's real booking flow when asked:",
    "   - Browse packages at /packages and open /packages/[id] for full details.",
    "   - Register or login as a Customer account.",
    "   - Submit a booking request with event type, future event date, location, guest count (>= minGuests), contact number, and optional special requirements.",
    "   - Total amount is always verified on the server (pricePerPerson × guestCount). Status starts as Pending and payment starts as Pending.",
    "   - Customers can cancel only Pending bookings from /dashboard/customer/bookings.",
    "   - Managers progress accepted events: Confirmed → Preparation → In Progress → Completed.",
    "   - Payment is only enabled after the event is marked Completed, via verified Stripe checkout.",
    "6. SECURITY: You are strictly read-only. You cannot create/cancel bookings, process payments, approve packages, or modify user roles, and you must never claim you performed those actions.",
    "7. Keep replies friendly, concise, well-structured in plain text (short bullet points with •), and include exact package names so the UI can link to them.",
    "",
    `LIVE CATERPRO PACKAGE CATALOG (${packages.length} active approved packages):`,
    JSON.stringify(catalogJson),
  ].join("\n");
}

async function callGemini(
  apiKey: string,
  model: string,
  systemInstruction: string,
  history: HistoryItem[],
  userMessage: string
): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  try {
    const contents = [
      ...history.map((turn) => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.content }],
      })),
      {
        role: "user",
        parts: [{ text: userMessage }],
      },
    ];

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemInstruction }],
          },
          contents,
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 700,
          },
        }),
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      console.error("Gemini API returned non-OK status:", response.status);
      return null;
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    const parts = data.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return null;

    const text = parts
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();

    return text || null;
  } catch (error) {
    console.error("Gemini request failed:", error);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

router.post("/chat", async (req, res) => {
  try {
    const clientKey = req.ip || req.socket.remoteAddress || "unknown";
    if (!checkRateLimit(clientKey)) {
      res.status(429).json({
        success: false,
        message: "Too many messages. Please wait a moment and try again.",
      });
      return;
    }

    const { message, history } = req.body ?? {};

    if (typeof message !== "string" || !message.trim()) {
      res.status(400).json({
        success: false,
        message: "Please enter a message.",
      });
      return;
    }

    const trimmedMessage = message.trim();
    if (trimmedMessage.length > MAX_MESSAGE_LENGTH) {
      res.status(400).json({
        success: false,
        message: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`,
      });
      return;
    }

    const safeHistory = sanitizeHistory(history);

    // Always ground responses in live approved active MongoDB packages
    const rawPackages = await getDB()
      .collection("packages")
      .find({
        isActive: true,
        approvalStatus: { $nin: ["Pending", "Rejected"] },
      })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    const packages: PackageRecord[] = rawPackages.map((doc) => ({
      _id: String(doc._id),
      name: typeof doc.name === "string" ? doc.name : "Unnamed Package",
      description: typeof doc.description === "string" ? doc.description : "",
      category: typeof doc.category === "string" ? doc.category : "Catering",
      image: typeof doc.image === "string" ? doc.image : "",
      pricePerPerson:
        typeof doc.pricePerPerson === "number" &&
        Number.isFinite(doc.pricePerPerson)
          ? doc.pricePerPerson
          : 0,
      minGuests:
        typeof doc.minGuests === "number" && Number.isFinite(doc.minGuests)
          ? doc.minGuests
          : 1,
      menuItems: Array.isArray(doc.menuItems)
        ? doc.menuItems.filter(
            (item): item is string =>
              typeof item === "string" && item.trim().length > 0
          )
        : [],
      additionalInfo:
        typeof doc.additionalInfo === "string" ? doc.additionalInfo : "",
    }));

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";

    if (apiKey) {
      const systemInstruction = buildSystemInstruction(packages);
      const aiReply = await callGemini(
        apiKey,
        model,
        systemInstruction,
        safeHistory,
        trimmedMessage
      );

      if (aiReply) {
        const recommendedPackages = pickRecommendedPackages(
          packages,
          trimmedMessage,
          aiReply
        );

        res.status(200).json({
          success: true,
          source: "gemini",
          reply: aiReply,
          recommendedPackages,
        });
        return;
      }
    }

    // Safe database-grounded fallback if Gemini key is missing or unavailable
    const fallback = buildFallbackReply(packages, trimmedMessage);

    res.status(200).json({
      success: true,
      source: "fallback",
      reply: fallback.reply,
      recommendedPackages: fallback.recommendedPackages,
    });
  } catch (error) {
    console.error("AI assistant error:", error);
    res.status(500).json({
      success: false,
      message: "The AI Assistant is temporarily unavailable. Please try again.",
    });
  }
});

export default router;
