import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import {
  verifyToken,
  adminOnly,
  type AuthenticatedRequest,
} from "../middleware/authMiddleware.js";

const router = Router();

const usersCol = () =>
  getDB().collection<{
    _id: ObjectId | string;
    id?: string;
    name?: string;
    email?: string;
    role?: string;
    image?: string | null;
    createdAt?: Date | string;
  }>("user");

const packagesCol = () => getDB().collection("packages");
const bookingsCol = () => getDB().collection("bookings");
const paymentsCol = () => getDB().collection("payments");
const categoriesCol = () => getDB().collection("categories");

const ALLOWED_ROLES = ["customer", "manager", "admin"] as const;
const ALLOWED_APPROVAL_STATUSES = ["Approved", "Rejected"] as const;

type SafeUserInfo = {
  id: string;
  name: string;
  email: string | null;
};

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeApprovalStatus(raw: unknown): "Pending" | "Approved" | "Rejected" {
  if (raw === "Pending" || raw === "Rejected" || raw === "Approved") {
    return raw;
  }
  return "Approved";
}

async function buildUserMap(ids: string[]): Promise<Map<string, SafeUserInfo>> {
  const unique = Array.from(new Set(ids.filter((id) => id.length > 0)));
  const map = new Map<string, SafeUserInfo>();
  if (unique.length === 0) return map;

  const objectIds = unique
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  const filters: Record<string, unknown>[] = [{ id: { $in: unique } }];
  if (objectIds.length > 0) {
    filters.unshift({ _id: { $in: objectIds } });
  }

  const docs = await usersCol()
    .find({ $or: filters }, { projection: { _id: 1, id: 1, name: 1, email: 1 } })
    .toArray();

  for (const doc of docs) {
    const idStr =
      typeof doc.id === "string" && doc.id ? doc.id : String(doc._id);
    const info: SafeUserInfo = {
      id: idStr,
      name:
        typeof doc.name === "string" && doc.name.trim()
          ? doc.name.trim()
          : "User",
      email:
        typeof doc.email === "string" && doc.email.trim()
          ? doc.email.trim()
          : null,
    };
    map.set(String(doc._id), info);
    if (typeof doc.id === "string" && doc.id) {
      map.set(doc.id, info);
    }
  }

  return map;
}

// Enforce authentication and admin role on every route in this router.
router.use(verifyToken, adminOnly);

// Admin health/access test route (preserved for existing dashboard check)
router.get("/dashboard", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Welcome to CaterPro Admin Dashboard!",
  });
});

// OVERVIEW: Aggregated platform statistics + recent bookings & verified transactions
router.get("/overview", async (_req, res) => {
  try {
    const [
      totalCustomers,
      totalManagers,
      totalPackages,
      pendingPackageApprovals,
      totalBookings,
      completedEvents,
      verifiedPaymentsAll,
      recentBookingsRaw,
      recentPaymentsRaw,
    ] = await Promise.all([
      usersCol().countDocuments({
        $or: [{ role: "customer" }, { role: { $exists: false } }],
      }),
      usersCol().countDocuments({ role: "manager" }),
      packagesCol().countDocuments({}),
      packagesCol().countDocuments({ approvalStatus: "Pending" }),
      bookingsCol().countDocuments({}),
      bookingsCol().countDocuments({ bookingStatus: "Completed" }),
      paymentsCol()
        .find({ paymentStatus: "Paid" }, { projection: { amount: 1 } })
        .toArray(),
      bookingsCol().find({}).sort({ createdAt: -1 }).limit(5).toArray(),
      paymentsCol()
        .find({ paymentStatus: "Paid" })
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
    ]);

    const totalVerifiedRevenue = verifiedPaymentsAll.reduce((sum, item) => {
      const amount =
        typeof item.amount === "number" && Number.isFinite(item.amount)
          ? item.amount
          : 0;
      return sum + amount;
    }, 0);

    const recentBookingIds = recentPaymentsRaw
      .map((p) => p.bookingId)
      .filter((id): id is ObjectId => id instanceof ObjectId);

    const bookingLookup = new Map<
      string,
      { packageName: string; eventDate: Date | string | null }
    >();
    if (recentBookingIds.length > 0) {
      const bDocs = await bookingsCol()
        .find(
          { _id: { $in: recentBookingIds } },
          { projection: { _id: 1, packageName: 1, eventDate: 1 } }
        )
        .toArray();
      for (const b of bDocs) {
        bookingLookup.set(String(b._id), {
          packageName:
            typeof b.packageName === "string"
              ? b.packageName
              : "Catering Package",
          eventDate: (b.eventDate as Date | string | null) ?? null,
        });
      }
    }

    const userIdsToResolve: string[] = [];
    for (const b of recentBookingsRaw) {
      if (typeof b.customerId === "string") userIdsToResolve.push(b.customerId);
      if (typeof b.managerId === "string") userIdsToResolve.push(b.managerId);
    }
    for (const p of recentPaymentsRaw) {
      if (typeof p.customerId === "string") userIdsToResolve.push(p.customerId);
    }
    const userMap = await buildUserMap(userIdsToResolve);

    const recentBookings = recentBookingsRaw.map((b) => ({
      _id: b._id,
      packageName: b.packageName,
      eventDate: b.eventDate,
      guestCount: b.guestCount,
      totalAmount: b.totalAmount,
      bookingStatus: b.bookingStatus,
      paymentStatus: b.paymentStatus,
      customer:
        typeof b.customerId === "string"
          ? userMap.get(b.customerId) ?? null
          : null,
      manager:
        typeof b.managerId === "string"
          ? userMap.get(b.managerId) ?? null
          : null,
      createdAt: b.createdAt ?? null,
    }));

    const recentTransactions = recentPaymentsRaw.map((p) => {
      const bInfo = bookingLookup.get(String(p.bookingId));
      return {
        _id: p._id,
        bookingId: p.bookingId,
        packageName: bInfo?.packageName ?? "Catering Package",
        paymentIntentId:
          typeof p.paymentIntentId === "string" ? p.paymentIntentId : "",
        amount:
          typeof p.amount === "number" && Number.isFinite(p.amount)
            ? p.amount
            : 0,
        currency: typeof p.currency === "string" ? p.currency : "BDT",
        paymentStatus: "Paid",
        customer:
          typeof p.customerId === "string"
            ? userMap.get(p.customerId) ?? null
            : null,
        createdAt: p.createdAt ?? null,
      };
    });

    res.status(200).json({
      success: true,
      data: {
        stats: {
          totalCustomers,
          totalManagers,
          totalPackages,
          pendingPackageApprovals,
          totalBookings,
          completedEvents,
          totalVerifiedRevenue,
          totalVerifiedTransactions: verifiedPaymentsAll.length,
        },
        recentBookings,
        recentTransactions,
      },
    });
  } catch (error) {
    console.error("Admin overview error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load admin overview",
    });
  }
});

// USERS: List all users (safe fields only)
router.get("/users", async (req, res) => {
  try {
    const search =
      typeof req.query.search === "string" ? req.query.search.trim() : "";
    const roleFilter =
      typeof req.query.role === "string" ? req.query.role.trim() : "";

    const filter: Record<string, unknown> = {};
    const conditions: Record<string, unknown>[] = [];

    if (
      roleFilter &&
      (ALLOWED_ROLES as readonly string[]).includes(roleFilter)
    ) {
      if (roleFilter === "customer") {
        conditions.push({
          $or: [{ role: "customer" }, { role: { $exists: false } }],
        });
      } else {
        conditions.push({ role: roleFilter });
      }
    }

    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      conditions.push({ $or: [{ name: regex }, { email: regex }] });
    }

    if (conditions.length > 0) {
      filter.$and = conditions;
    }

    const docs = await usersCol()
      .find(filter, {
        projection: {
          _id: 1,
          id: 1,
          name: 1,
          email: 1,
          role: 1,
          image: 1,
          createdAt: 1,
        },
      })
      .sort({ createdAt: -1 })
      .toArray();

    const data = docs.map((doc) => ({
      _id: String(doc._id),
      id: typeof doc.id === "string" && doc.id ? doc.id : String(doc._id),
      name: typeof doc.name === "string" ? doc.name : "Unnamed User",
      email: typeof doc.email === "string" ? doc.email : "",
      role:
        typeof doc.role === "string" &&
        (ALLOWED_ROLES as readonly string[]).includes(doc.role)
          ? doc.role
          : "customer",
      image: typeof doc.image === "string" ? doc.image : null,
      createdAt: doc.createdAt ?? null,
    }));

    res.status(200).json({
      success: true,
      total: data.length,
      data,
    });
  } catch (error) {
    console.error("Admin users fetch error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch users",
    });
  }
});

// USERS: Securely change user role
router.patch(
  "/users/:id/role",
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const { role } = req.body;

      if (!id || !id.trim()) {
        res.status(400).json({
          success: false,
          message: "Invalid user ID",
        });
        return;
      }

      if (
        typeof role !== "string" ||
        !(ALLOWED_ROLES as readonly string[]).includes(role)
      ) {
        res.status(400).json({
          success: false,
          message: "Invalid role. Allowed roles: customer, manager, admin.",
        });
        return;
      }

      const filters: Record<string, unknown>[] = [{ id }];
      if (ObjectId.isValid(id)) {
        filters.unshift({ _id: new ObjectId(id) });
      }

      const targetUser = await usersCol().findOne(
        { $or: filters },
        { projection: { _id: 1, id: 1, role: 1, email: 1, name: 1 } }
      );

      if (!targetUser) {
        res.status(404).json({
          success: false,
          message: "User not found",
        });
        return;
      }

      const targetCanonicalId =
        typeof targetUser.id === "string" && targetUser.id
          ? targetUser.id
          : String(targetUser._id);
      const currentRole = targetUser.role || "customer";

      // Prevent admin from removing their own admin access
      const isSelf =
        req.user!.id === targetCanonicalId ||
        req.user!.id === String(targetUser._id);

      if (isSelf && role !== "admin") {
        res.status(400).json({
          success: false,
          message: "You cannot remove your own admin access.",
        });
        return;
      }

      // Protect against removing the last remaining admin account
      if (currentRole === "admin" && role !== "admin") {
        const adminCount = await usersCol().countDocuments({ role: "admin" });
        if (adminCount <= 1) {
          res.status(400).json({
            success: false,
            message: "Cannot demote the last remaining admin account.",
          });
          return;
        }
      }

      await usersCol().updateOne(
        { _id: targetUser._id },
        { $set: { role } }
      );

      res.status(200).json({
        success: true,
        message: `User role updated to ${role}.`,
        data: {
          id: targetCanonicalId,
          _id: String(targetUser._id),
          role,
        },
      });
    } catch (error) {
      console.error("Admin update role error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to update user role",
      });
    }
  }
);

// MANAGERS: List catering managers with real package/booking counts
router.get("/managers", async (_req, res) => {
  try {
    const managerDocs = await usersCol()
      .find(
        { role: "manager" },
        {
          projection: {
            _id: 1,
            id: 1,
            name: 1,
            email: 1,
            role: 1,
            image: 1,
            createdAt: 1,
          },
        }
      )
      .sort({ createdAt: -1 })
      .toArray();

    const [allPackages, allBookings] = await Promise.all([
      packagesCol()
        .find({}, { projection: { managerId: 1, isActive: 1 } })
        .toArray(),
      bookingsCol()
        .find({}, { projection: { managerId: 1, bookingStatus: 1 } })
        .toArray(),
    ]);

    const data = managerDocs.map((doc) => {
      const idCandidates = new Set<string>([String(doc._id)]);
      if (typeof doc.id === "string" && doc.id) {
        idCandidates.add(doc.id);
      }

      const managerPackages = allPackages.filter(
        (p) => typeof p.managerId === "string" && idCandidates.has(p.managerId)
      );
      const managerBookings = allBookings.filter(
        (b) => typeof b.managerId === "string" && idCandidates.has(b.managerId)
      );

      return {
        _id: String(doc._id),
        id: typeof doc.id === "string" && doc.id ? doc.id : String(doc._id),
        name: typeof doc.name === "string" ? doc.name : "Manager",
        email: typeof doc.email === "string" ? doc.email : "",
        image: typeof doc.image === "string" ? doc.image : null,
        createdAt: doc.createdAt ?? null,
        totalPackages: managerPackages.length,
        activePackages: managerPackages.filter((p) => p.isActive).length,
        totalBookings: managerBookings.length,
        completedEvents: managerBookings.filter(
          (b) => b.bookingStatus === "Completed"
        ).length,
      };
    });

    res.status(200).json({
      success: true,
      total: data.length,
      data,
    });
  } catch (error) {
    console.error("Admin managers fetch error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch catering managers",
    });
  }
});

// PACKAGES: View all packages (with manager info & normalized approval status)
router.get("/packages", async (_req, res) => {
  try {
    const docs = await packagesCol().find({}).sort({ createdAt: -1 }).toArray();

    const managerIds = docs
      .map((p) => p.managerId)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    const managerMap = await buildUserMap(managerIds);

    const data = docs.map((pkg) => ({
      ...pkg,
      approvalStatus: normalizeApprovalStatus(pkg.approvalStatus),
      manager:
        typeof pkg.managerId === "string"
          ? managerMap.get(pkg.managerId) ?? null
          : null,
    }));

    res.status(200).json({
      success: true,
      total: data.length,
      data,
    });
  } catch (error) {
    console.error("Admin packages fetch error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch packages",
    });
  }
});

// PACKAGES: Approve or reject package
router.patch(
  "/packages/:id/approval",
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;

      if (!id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: "Invalid package ID",
        });
        return;
      }

      if (
        typeof status !== "string" ||
        !(ALLOWED_APPROVAL_STATUSES as readonly string[]).includes(status)
      ) {
        res.status(400).json({
          success: false,
          message: "Status must be Approved or Rejected.",
        });
        return;
      }

      const now = new Date();
      const result = await packagesCol().updateOne(
        { _id: new ObjectId(id) },
        {
          $set: {
            approvalStatus: status,
            reviewedBy: req.user!.id,
            reviewedAt: now,
            updatedAt: now,
          },
        }
      );

      if (result.matchedCount === 0) {
        res.status(404).json({
          success: false,
          message: "Package not found",
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: `Package marked as ${status}.`,
        data: { _id: id, approvalStatus: status, reviewedAt: now },
      });
    } catch (error) {
      console.error("Admin package approval error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to update package approval status",
      });
    }
  }
);

// PACKAGES: Deactivate inappropriate package
router.patch("/packages/:id/deactivate", async (req, res) => {
  try {
    const { id } = req.params;

    if (!id || !ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid package ID",
      });
      return;
    }

    const result = await packagesCol().updateOne(
      { _id: new ObjectId(id), isActive: true },
      { $set: { isActive: false, updatedAt: new Date() } }
    );

    if (result.matchedCount === 0) {
      res.status(404).json({
        success: false,
        message: "Active package not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Package deactivated successfully.",
    });
  } catch (error) {
    console.error("Admin package deactivate error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to deactivate package",
    });
  }
});

// CATEGORIES: List all categories with package usage count
router.get("/categories", async (_req, res) => {
  try {
    const [categoryDocs, packageDocs] = await Promise.all([
      categoriesCol().find({}).sort({ name: 1 }).toArray(),
      packagesCol().find({}, { projection: { category: 1 } }).toArray(),
    ]);

    const usageMap = new Map<string, number>();
    for (const pkg of packageDocs) {
      if (typeof pkg.category === "string" && pkg.category.trim()) {
        const key = pkg.category.trim().toLowerCase();
        usageMap.set(key, (usageMap.get(key) || 0) + 1);
      }
    }

    const data = categoryDocs.map((cat) => {
      const catName = typeof cat.name === "string" ? cat.name : "";
      return {
        _id: String(cat._id),
        name: catName,
        description:
          typeof cat.description === "string" ? cat.description : "",
        packageCount: usageMap.get(catName.trim().toLowerCase()) || 0,
        createdAt: cat.createdAt ?? null,
        updatedAt: cat.updatedAt ?? null,
      };
    });

    res.status(200).json({
      success: true,
      total: data.length,
      data,
    });
  } catch (error) {
    console.error("Admin categories fetch error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch categories",
    });
  }
});

// CATEGORIES: Create new category
router.post("/categories", async (req, res) => {
  try {
    const { name, description } = req.body;

    if (typeof name !== "string" || !name.trim() || name.trim().length > 60) {
      res.status(400).json({
        success: false,
        message: "Category name is required (max 60 characters).",
      });
      return;
    }

    const trimmedName = name.trim();
    const existing = await categoriesCol().findOne({
      name: { $regex: `^${escapeRegex(trimmedName)}$`, $options: "i" },
    });

    if (existing) {
      res.status(409).json({
        success: false,
        message: "A category with this name already exists.",
      });
      return;
    }

    const now = new Date();
    const newCategory = {
      name: trimmedName,
      description:
        typeof description === "string" ? description.trim().slice(0, 300) : "",
      createdAt: now,
      updatedAt: now,
    };

    const result = await categoriesCol().insertOne(newCategory);

    res.status(201).json({
      success: true,
      message: "Category created successfully.",
      data: {
        ...newCategory,
        _id: String(result.insertedId),
        packageCount: 0,
      },
    });
  } catch (error) {
    console.error("Admin create category error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to create category",
    });
  }
});

// CATEGORIES: Update category
router.patch("/categories/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description } = req.body;

    if (!id || !ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid category ID",
      });
      return;
    }

    const existing = await categoriesCol().findOne({ _id: new ObjectId(id) });
    if (!existing) {
      res.status(404).json({
        success: false,
        message: "Category not found",
      });
      return;
    }

    const trimmedName =
      typeof name === "string" ? name.trim() : String(existing.name || "");
    if (!trimmedName || trimmedName.length > 60) {
      res.status(400).json({
        success: false,
        message: "Category name is required (max 60 characters).",
      });
      return;
    }

    const duplicate = await categoriesCol().findOne({
      _id: { $ne: new ObjectId(id) },
      name: { $regex: `^${escapeRegex(trimmedName)}$`, $options: "i" },
    });

    if (duplicate) {
      res.status(409).json({
        success: false,
        message: "Another category with this name already exists.",
      });
      return;
    }

    const oldName = typeof existing.name === "string" ? existing.name : "";
    const trimmedDesc =
      typeof description === "string"
        ? description.trim().slice(0, 300)
        : typeof existing.description === "string"
          ? existing.description
          : "";

    const now = new Date();
    await categoriesCol().updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          name: trimmedName,
          description: trimmedDesc,
          updatedAt: now,
        },
      }
    );

    // Keep package category references consistent if renamed
    if (oldName && oldName !== trimmedName) {
      await packagesCol().updateMany(
        { category: { $regex: `^${escapeRegex(oldName)}$`, $options: "i" } },
        { $set: { category: trimmedName, updatedAt: now } }
      );
    }

    const packageCount = await packagesCol().countDocuments({
      category: { $regex: `^${escapeRegex(trimmedName)}$`, $options: "i" },
    });

    res.status(200).json({
      success: true,
      message: "Category updated successfully.",
      data: {
        _id: id,
        name: trimmedName,
        description: trimmedDesc,
        packageCount,
        updatedAt: now,
      },
    });
  } catch (error) {
    console.error("Admin update category error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to update category",
    });
  }
});

// CATEGORIES: Delete category (blocked if referenced by any package)
router.delete("/categories/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!id || !ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        message: "Invalid category ID",
      });
      return;
    }

    const category = await categoriesCol().findOne({ _id: new ObjectId(id) });
    if (!category) {
      res.status(404).json({
        success: false,
        message: "Category not found",
      });
      return;
    }

    const catName = typeof category.name === "string" ? category.name.trim() : "";
    if (catName) {
      const inUseCount = await packagesCol().countDocuments({
        category: { $regex: `^${escapeRegex(catName)}$`, $options: "i" },
      });
      if (inUseCount > 0) {
        res.status(409).json({
          success: false,
          message: `Cannot delete "${catName}" because ${inUseCount} ${inUseCount === 1 ? "package uses" : "packages use"} this category.`,
        });
        return;
      }
    }

    await categoriesCol().deleteOne({ _id: new ObjectId(id) });

    res.status(200).json({
      success: true,
      message: `Category "${catName}" deleted successfully.`,
    });
  } catch (error) {
    console.error("Admin delete category error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to delete category",
    });
  }
});

// BOOKINGS: View all bookings with customer & manager info
router.get("/bookings", async (req, res) => {
  try {
    const bookingStatus =
      typeof req.query.bookingStatus === "string"
        ? req.query.bookingStatus.trim()
        : "";
    const paymentStatus =
      typeof req.query.paymentStatus === "string"
        ? req.query.paymentStatus.trim()
        : "";

    const filter: Record<string, unknown> = {};
    if (bookingStatus) filter.bookingStatus = bookingStatus;
    if (paymentStatus) filter.paymentStatus = paymentStatus;

    const docs = await bookingsCol()
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    const userIds: string[] = [];
    for (const b of docs) {
      if (typeof b.customerId === "string") userIds.push(b.customerId);
      if (typeof b.managerId === "string") userIds.push(b.managerId);
    }
    const userMap = await buildUserMap(userIds);

    const data = docs.map((b) => ({
      ...b,
      customer:
        typeof b.customerId === "string"
          ? userMap.get(b.customerId) ?? null
          : null,
      manager:
        typeof b.managerId === "string"
          ? userMap.get(b.managerId) ?? null
          : null,
    }));

    res.status(200).json({
      success: true,
      total: data.length,
      data,
    });
  } catch (error) {
    console.error("Admin bookings fetch error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch bookings",
    });
  }
});

// TRANSACTIONS: View all verified Stripe transactions (read-only)
router.get("/transactions", async (_req, res) => {
  try {
    const verified = await paymentsCol()
      .find({ paymentStatus: "Paid" })
      .sort({ createdAt: -1 })
      .toArray();

    const bookingIds = verified
      .map((p) => p.bookingId)
      .filter((id): id is ObjectId => id instanceof ObjectId);

    const bookingMap = new Map<
      string,
      { packageName: string; eventDate: Date | string | null; bookingStatus: string }
    >();
    if (bookingIds.length > 0) {
      const bDocs = await bookingsCol()
        .find(
          { _id: { $in: bookingIds } },
          {
            projection: {
              _id: 1,
              packageName: 1,
              eventDate: 1,
              bookingStatus: 1,
            },
          }
        )
        .toArray();
      for (const b of bDocs) {
        bookingMap.set(String(b._id), {
          packageName:
            typeof b.packageName === "string"
              ? b.packageName
              : "Catering Package",
          eventDate: (b.eventDate as Date | string | null) ?? null,
          bookingStatus:
            typeof b.bookingStatus === "string" ? b.bookingStatus : "Completed",
        });
      }
    }

    const customerIds = verified
      .map((p) => p.customerId)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    const customerMap = await buildUserMap(customerIds);

    let totalVerifiedRevenue = 0;

    const data = verified.map((p) => {
      const amount =
        typeof p.amount === "number" && Number.isFinite(p.amount)
          ? p.amount
          : 0;
      totalVerifiedRevenue += amount;
      const bInfo = bookingMap.get(String(p.bookingId));

      return {
        _id: String(p._id),
        bookingId: String(p.bookingId),
        packageName: bInfo?.packageName ?? "Catering Package",
        eventDate: bInfo?.eventDate ?? null,
        bookingStatus: bInfo?.bookingStatus ?? null,
        paymentIntentId:
          typeof p.paymentIntentId === "string" ? p.paymentIntentId : "",
        amount,
        currency: typeof p.currency === "string" ? p.currency : "BDT",
        paymentStatus: "Paid",
        customer:
          typeof p.customerId === "string"
            ? customerMap.get(p.customerId) ?? null
            : null,
        createdAt: p.createdAt ?? null,
      };
    });

    res.status(200).json({
      success: true,
      totalTransactions: data.length,
      totalVerifiedRevenue,
      data,
    });
  } catch (error) {
    console.error("Admin transactions fetch error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch verified transactions",
    });
  }
});

export default router;
