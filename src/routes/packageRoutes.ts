import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import {
  verifyToken,
  managerOnly,
  type AuthenticatedRequest,
} from "../middleware/authMiddleware.js";

const router = Router();
const collection = () => getDB().collection("packages");

// GET: সব Active Packages (Public)
router.get("/", async (_req, res) => {
  try {
    const packages = await collection()
      .find({ isActive: true })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      total: packages.length,
      data: packages,
    });
  } catch {
    res.status(500).json({ success: false, message: "Failed to fetch packages" });
  }
});

// GET: Manager-এর নিজের Packages
router.get(
  "/mine",
  verifyToken,
  managerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const packages = await collection()
        .find({ managerId: req.user!.id })
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        total: packages.length,
        data: packages,
      });
    } catch {
      res.status(500).json({ success: false, message: "Failed to fetch your packages" });
    }
  }
);

// GET: নির্দিষ্ট Package
router.get("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!id || !ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid package ID" });
      return;
    }

    const packageData = await collection().findOne({
      _id: new ObjectId(id),
      isActive: true,
    });

    if (!packageData) {
      res.status(404).json({ success: false, message: "Package not found" });
      return;
    }

    res.status(200).json({ success: true, data: packageData });
  } catch {
    res.status(500).json({ success: false, message: "Failed to fetch package" });
  }
});

// POST: নতুন Package তৈরি
router.post(
  "/",
  verifyToken,
  managerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const {
        name,
        description,
        category,
        image,
        pricePerPerson,
        minGuests,
        menuItems,
        additionalInfo,
      } = req.body;

      if (
        typeof name !== "string" ||
        !name.trim() ||
        typeof description !== "string" ||
        !description.trim() ||
        typeof category !== "string" ||
        !category.trim() ||
        typeof image !== "string" ||
        !image.trim() ||
        typeof pricePerPerson !== "number" ||
        pricePerPerson <= 0 ||
        typeof minGuests !== "number" ||
        minGuests < 1 ||
        !Array.isArray(menuItems)
      ) {
        res.status(400).json({
          success: false,
          message: "Please provide valid package information",
        });
        return;
      }

      const newPackage = {
        name: name.trim(),
        description: description.trim(),
        category: category.trim(),
        image: image.trim(),
        pricePerPerson,
        minGuests,
        menuItems,
        additionalInfo:
          typeof additionalInfo === "string" ? additionalInfo : "",
        managerId: req.user!.id,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await collection().insertOne(newPackage);

      res.status(201).json({
        success: true,
        message: "Package created successfully",
        data: { ...newPackage, _id: result.insertedId },
      });
    } catch {
      res.status(500).json({ success: false, message: "Failed to create package" });
    }
  }
);

// PATCH: নিজের Package Update
router.patch(
  "/:id",
  verifyToken,
  managerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;

      if (!id || !ObjectId.isValid(id)) {
        res.status(400).json({ success: false, message: "Invalid package ID" });
        return;
      }

      const allowedFields = [
        "name",
        "description",
        "category",
        "image",
        "pricePerPerson",
        "minGuests",
        "menuItems",
        "additionalInfo",
      ];

      const updates: Record<string, unknown> = {};

      for (const field of allowedFields) {
        if (req.body[field] !== undefined) {
          updates[field] = req.body[field];
        }
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ success: false, message: "No valid fields to update" });
        return;
      }

      if (
        ("pricePerPerson" in updates &&
          (typeof updates.pricePerPerson !== "number" || updates.pricePerPerson <= 0)) ||
        ("minGuests" in updates &&
          (typeof updates.minGuests !== "number" || updates.minGuests < 1)) ||
        ("menuItems" in updates && !Array.isArray(updates.menuItems))
      ) {
        res.status(400).json({ success: false, message: "Invalid package information" });
        return;
      }

      updates.updatedAt = new Date();

      const result = await collection().updateOne(
        {
          _id: new ObjectId(id),
          managerId: req.user!.id,
          isActive: true,
        },
        { $set: updates }
      );

      if (result.matchedCount === 0) {
        res.status(404).json({
          success: false,
          message: "Package not found or you do not own this package",
        });
        return;
      }

      const updatedPackage = await collection().findOne({ _id: new ObjectId(id) });

      res.status(200).json({
        success: true,
        message: "Package updated successfully",
        data: updatedPackage,
      });
    } catch {
      res.status(500).json({ success: false, message: "Failed to update package" });
    }
  }
);

// DELETE: নিজের Package Inactive করা
router.delete(
  "/:id",
  verifyToken,
  managerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;

      if (!id || !ObjectId.isValid(id)) {
        res.status(400).json({ success: false, message: "Invalid package ID" });
        return;
      }

      const result = await collection().updateOne(
        {

            
          _id: new ObjectId(id),
          managerId: req.user!.id,
          isActive: true,
        },
        { $set: { isActive: false, updatedAt: new Date() } }
      );

      if (result.matchedCount === 0) {
        res.status(404).json({
          success: false,
          message: "Package not found or you do not own this package",
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: "Package deleted successfully",
      });
    } catch {
      res.status(500).json({ success: false, message: "Failed to delete package" });
    }
  }
);

export default router;