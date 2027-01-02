import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import {
  verifyToken,
  managerOnly,
  customerOnly,
  type AuthenticatedRequest,
} from "../middleware/authMiddleware.js";

const router = Router();

const bookings = () => getDB().collection("bookings");
const packages = () => getDB().collection("packages");

// CUSTOMER: Create Booking
router.post(
  "/",
  verifyToken,
  customerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const {
        packageId,
        eventType,
        eventDate,
        eventLocation,
        guestCount,
        contactNumber,
        specialRequirements,
      } = req.body;

      const phoneDigits =
        typeof contactNumber === "string"
          ? contactNumber.replace(/\D/g, "")
          : "";

      if (
        typeof packageId !== "string" ||
        !ObjectId.isValid(packageId) ||
        typeof eventType !== "string" ||
        !eventType.trim() ||
        eventType.trim().length > 100 ||
        typeof eventDate !== "string" ||
        !eventDate ||
        typeof eventLocation !== "string" ||
        !eventLocation.trim() ||
        eventLocation.trim().length > 300 ||
        typeof contactNumber !== "string" ||
        !contactNumber.trim() ||
        !/^[+\d\s()-]+$/.test(contactNumber.trim()) ||
        phoneDigits.length < 7 ||
        phoneDigits.length > 20 ||
        typeof guestCount !== "number" ||
        !Number.isInteger(guestCount) ||
        guestCount < 1
      ) {
        res.status(400).json({
          success: false,
          message: "Please provide valid booking information",
        });
        return;
      }

      const date = new Date(eventDate);

      if (Number.isNaN(date.getTime()) || date <= new Date()) {
        res.status(400).json({
          success: false,
          message: "Event date must be in the future",
        });
        return;
      }

      const packageData = await packages().findOne({
        _id: new ObjectId(packageId),
        isActive: true,
        approvalStatus: { $nin: ["Pending", "Rejected"] },
      });

      if (!packageData) {
        res.status(404).json({
          success: false,
          message: "Package not found",
        });
        return;
      }

      if (
        typeof packageData.pricePerPerson !== "number" ||
        typeof packageData.minGuests !== "number"
      ) {
        res.status(400).json({
          success: false,
          message: "Package pricing information is invalid",
        });
        return;
      }

      if (guestCount < packageData.minGuests) {
        res.status(400).json({
          success: false,
          message: `Minimum ${packageData.minGuests} guests required`,
        });
        return;
      }

      const totalAmount = packageData.pricePerPerson * guestCount;

      const booking = {
        packageId: new ObjectId(packageId),
        packageName: packageData.name,
        packageImage: packageData.image,
        managerId: packageData.managerId,
        customerId: req.user!.id,
        eventType: eventType.trim(),
        eventDate: date,
        eventLocation: eventLocation.trim(),
        guestCount,
        contactNumber: contactNumber.trim(),
        pricePerPerson: packageData.pricePerPerson,
        totalAmount,
        specialRequirements:
          typeof specialRequirements === "string"
            ? specialRequirements.trim().slice(0, 1000)
            : "",
        bookingStatus: "Pending",
        paymentStatus: "Pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await bookings().insertOne(booking);

      res.status(201).json({
        success: true,
        message: "Booking request submitted successfully",
        data: {
          ...booking,
          _id: result.insertedId,
        },
      });
    } catch (error) {
      console.error("Booking creation error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to create booking",
      });
    }
  }
);

// CUSTOMER: Get own bookings
router.get(
  "/my-bookings",
  verifyToken,
  customerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const data = await bookings()
        .find({ customerId: req.user!.id })
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        total: data.length,
        data,
      });
    } catch {
      res.status(500).json({
        success: false,
        message: "Failed to fetch bookings",
      });
    }
  }
);

// CUSTOMER: Cancel own Pending booking
router.patch(
  "/:id/cancel",
  verifyToken,
  customerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;

      if (!id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: "Invalid booking ID",
        });
        return;
      }

      const booking = await bookings().findOne({
        _id: new ObjectId(id),
        customerId: req.user!.id,
      });

      if (!booking) {
        res.status(404).json({
          success: false,
          message: "Booking not found",
        });
        return;
      }

      if (booking.bookingStatus !== "Pending") {
        res.status(400).json({
          success: false,
          message: "Only pending bookings can be cancelled",
        });
        return;
      }

      const now = new Date();
      const result = await bookings().updateOne(
        {
          _id: new ObjectId(id),
          customerId: req.user!.id,
          bookingStatus: "Pending",
        },
        {
          $set: {
            bookingStatus: "Cancelled",
            cancelledAt: now,
            updatedAt: now,
          },
        }
      );

      if (result.modifiedCount === 0) {
        res.status(409).json({
          success: false,
          message: "Booking status has changed. Please refresh and try again.",
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: "Booking cancelled successfully",
        data: {
          _id: id,
          bookingStatus: "Cancelled",
          cancelledAt: now,
        },
      });
    } catch (error) {
      console.error("Booking cancellation error:", error);
      res.status(500).json({
        success: false,
        message: "Failed to cancel booking",
      });
    }
  }
);

// MANAGER: Get bookings assigned to manager
router.get(
  "/manager",
  verifyToken,
  managerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const data = await bookings()
        .find({ managerId: req.user!.id })
        .sort({ createdAt: -1 })
        .toArray();

      const uniqueCustomerIds = Array.from(
        new Set(
          data
            .map((item) => item.customerId)
            .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
      );

      const customerMap = new Map<
        string,
        { name: string; email: string | null }
      >();

      if (uniqueCustomerIds.length > 0) {
        const objectIds = uniqueCustomerIds
          .filter((id) => ObjectId.isValid(id))
          .map((id) => new ObjectId(id));

        const usersCollection = getDB().collection<{
          _id: ObjectId | string;
          id?: string;
          name?: string;
          email?: string;
        }>("user");

        const userFilters: Record<string, unknown>[] = [
          { id: { $in: uniqueCustomerIds } },
        ];
        if (objectIds.length > 0) {
          userFilters.unshift({ _id: { $in: objectIds } });
        }

        const userDocs = await usersCollection
          .find(
            { $or: userFilters },
            { projection: { _id: 1, id: 1, name: 1, email: 1 } }
          )
          .toArray();

        for (const doc of userDocs) {
          const safeInfo = {
            name:
              typeof doc.name === "string" && doc.name.trim()
                ? doc.name.trim()
                : "Customer",
            email:
              typeof doc.email === "string" && doc.email.trim()
                ? doc.email.trim()
                : null,
          };
          if (doc._id) {
            customerMap.set(String(doc._id), safeInfo);
          }
          if (typeof doc.id === "string" && doc.id) {
            customerMap.set(doc.id, safeInfo);
          }
        }
      }

      const enriched = data.map((item) => ({
        ...item,
        customer:
          typeof item.customerId === "string"
            ? customerMap.get(item.customerId) ?? null
            : null,
      }));

      res.status(200).json({
        success: true,
        total: enriched.length,
        data: enriched,
      });
    } catch {
      res.status(500).json({
        success: false,
        message: "Failed to fetch manager bookings",
      });
    }
  }
);

// MANAGER: Accept or Reject booking
// MANAGER: Update booking status
router.patch(
  "/:id/status",
  verifyToken,
  managerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;

      if (!id || !ObjectId.isValid(id)) {
        res.status(400).json({
          success: false,
          message: "Invalid booking ID",
        });
        return;
      }

      const allowedStatuses = [
        "Confirmed",
        "Rejected",
        "Preparation",
        "In Progress",
        "Completed",
      ];

      if (typeof status !== "string" || !allowedStatuses.includes(status)) {
        res.status(400).json({
          success: false,
          message: "Invalid booking status",
        });
        return;
      }

      const booking = await bookings().findOne({
        _id: new ObjectId(id),
        managerId: req.user!.id,
      });

      if (!booking) {
        res.status(404).json({
          success: false,
          message: "Booking not found or not assigned to you",
        });
        return;
      }

      const allowedTransitions: Record<string, string[]> = {
        Pending: ["Confirmed", "Rejected"],
        Confirmed: ["Preparation"],
        Preparation: ["In Progress"],
        "In Progress": ["Completed"],
      };

      const currentStatus = booking.bookingStatus;

      if (!allowedTransitions[currentStatus]?.includes(status)) {
        res.status(400).json({
          success: false,
          message: `Cannot change booking status from ${currentStatus} to ${status}`,
        });
        return;
      }

      const result = await bookings().updateOne(
        {
          _id: new ObjectId(id),
          managerId: req.user!.id,
          bookingStatus: currentStatus,
        },
        {
          $set: {
            bookingStatus: status,
            updatedAt: new Date(),
          },
        }
      );

      if (result.modifiedCount === 0) {
        res.status(409).json({
          success: false,
          message: "Booking status was changed. Please refresh and try again.",
        });
        return;
      }

      res.status(200).json({
        success: true,
        message: `Booking status updated to ${status} successfully`,
      });
    } catch (error) {
      console.error("Booking status update error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to update booking status",
      });
    }
  }
);

export default router;