
import { Router } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { getDB } from "../config/db.js";
import {
  verifyToken,
  customerOnly,
  managerOnly,
  type AuthenticatedRequest,
} from "../middleware/authMiddleware.js";

const router = Router();

const bookings = () => getDB().collection("bookings");
const payments = () => getDB().collection("payments");

const getStripe = () => {
  const secretKey = process.env.STRIPE_SECRET_KEY;

  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is missing");
  }

  return new Stripe(secretKey);
};

// CUSTOMER: Create Stripe Payment Intent
router.post(
  "/create-intent",
  verifyToken,
  customerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const { bookingId } = req.body;

      if (
        typeof bookingId !== "string" ||
        !ObjectId.isValid(bookingId)
      ) {
        res.status(400).json({
          success: false,
          message: "Invalid booking ID",
        });
        return;
      }

      const booking = await bookings().findOne({
        _id: new ObjectId(bookingId),
        customerId: req.user!.id,
      });

      if (!booking) {
        res.status(404).json({
          success: false,
          message: "Booking not found",
        });
        return;
      }

      if (booking.bookingStatus !== "Completed") {
        res.status(400).json({
          success: false,
          message: "Payment is only allowed for completed bookings",
        });
        return;
      }

      if (booking.paymentStatus === "Paid") {
        res.status(400).json({
          success: false,
          message: "This booking has already been paid",
        });
        return;
      }

      if (
        typeof booking.totalAmount !== "number" ||
        !Number.isFinite(booking.totalAmount) ||
        booking.totalAmount <= 0
      ) {
        res.status(400).json({
          success: false,
          message: "Invalid booking amount",
        });
        return;
      }

      const stripe = getStripe();

      // Reuse an existing unpaid PaymentIntent if available.
      if (booking.paymentIntentId) {
        const existingIntent = await stripe.paymentIntents.retrieve(
          booking.paymentIntentId
        );

        if (
          existingIntent.status !== "succeeded" &&
          existingIntent.status !== "canceled"
        ) {
          res.status(200).json({
            success: true,
            message: "Existing payment session retrieved",
            data: {
              clientSecret: existingIntent.client_secret,
              paymentIntentId: existingIntent.id,
              amount: booking.totalAmount,
              currency: "BDT",
            },
          });
          return;
        }
      }

      const amountInPaisa = Math.round(booking.totalAmount * 100);

      const paymentIntent = await stripe.paymentIntents.create({
        amount: amountInPaisa,
        currency: "bdt",
        automatic_payment_methods: {
          enabled: true,
        },
        metadata: {
          bookingId: bookingId,
          customerId: req.user!.id,
        },
        description: `CaterPro booking: ${booking.packageName}`,
      });

      await bookings().updateOne(
        {
          _id: new ObjectId(bookingId),
          customerId: req.user!.id,
          paymentStatus: { $in: ["Pending", "Unpaid"] },
          bookingStatus: "Completed",
          $or: [
            { paymentIntentId: { $exists: false } },
            { paymentIntentId: null },
            { paymentIntentId: "" },
          ],
        },
        {
          $set: {
            paymentIntentId: paymentIntent.id,
            updatedAt: new Date(),
          },
        }
      );

      const updatedBooking = await bookings().findOne({
        _id: new ObjectId(bookingId),
        customerId: req.user!.id,
      });

      if (updatedBooking?.paymentIntentId !== paymentIntent.id) {
        await stripe.paymentIntents.cancel(paymentIntent.id);

        res.status(409).json({
          success: false,
          message: "Another payment session already exists. Please retry.",
        });
        return;
      }

      res.status(201).json({
        success: true,
        message: "Payment session created successfully",
        data: {
          clientSecret: paymentIntent.client_secret,
          paymentIntentId: paymentIntent.id,
          amount: booking.totalAmount,
          currency: "BDT",
        },
      });
    } catch (error) {
      console.error("Create payment intent error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to create payment session",
      });
    }
  }
);

// CUSTOMER: Verify Stripe Payment
router.post(
  "/verify",
  verifyToken,
  customerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const { paymentIntentId } = req.body;

      if (
        typeof paymentIntentId !== "string" ||
        !paymentIntentId.startsWith("pi_")
      ) {
        res.status(400).json({
          success: false,
          message: "Invalid payment intent ID",
        });
        return;
      }

      const stripe = getStripe();

      const paymentIntent =
        await stripe.paymentIntents.retrieve(paymentIntentId);

      if (paymentIntent.status !== "succeeded") {
        res.status(400).json({
          success: false,
          message: "Payment has not been completed",
        });
        return;
      }

      const bookingId = paymentIntent.metadata.bookingId;

      if (!bookingId || !ObjectId.isValid(bookingId)) {
        res.status(400).json({
          success: false,
          message: "Invalid booking reference",
        });
        return;
      }

      const booking = await bookings().findOne({
        _id: new ObjectId(bookingId),
        customerId: req.user!.id,
        paymentIntentId,
        bookingStatus: "Completed",
      });

      if (!booking) {
        res.status(404).json({
          success: false,
          message: "Matching completed booking not found",
        });
        return;
      }

      const expectedAmount = Math.round(booking.totalAmount * 100);

      if (
        paymentIntent.metadata.customerId !== req.user!.id ||
        paymentIntent.amount !== expectedAmount ||
        paymentIntent.currency !== "bdt"
      ) {
        res.status(400).json({
          success: false,
          message: "Payment verification failed",
        });
        return;
      }

      if (booking.paymentStatus === "Paid") {
        res.status(200).json({
          success: true,
          message: "Payment already verified",
        });
        return;
      }

      const result = await bookings().updateOne(
        {
          _id: new ObjectId(bookingId),
          customerId: req.user!.id,
          paymentIntentId,
          bookingStatus: "Completed",
          paymentStatus: { $in: ["Pending", "Unpaid"] },
        },
        {
          $set: {
            paymentStatus: "Paid",
            paidAt: new Date(),
            updatedAt: new Date(),
          },
        }
      );

      if (result.modifiedCount === 0) {
        res.status(409).json({
          success: false,
          message: "Payment status could not be updated",
        });
        return;
      }

      await payments().updateOne(
        { paymentIntentId },
        {
          $setOnInsert: {
            bookingId: new ObjectId(bookingId),
            customerId: req.user!.id,
            amount: booking.totalAmount,
            currency: "BDT",
            paymentIntentId,
            paymentStatus: "Paid",
            createdAt: new Date(),
          },
        },
        { upsert: true }
      );

      res.status(200).json({
        success: true,
        message: "Payment verified successfully",
      });
    } catch (error) {
      console.error("Payment verification error:", error);

      res.status(500).json({
        success: false,
        message: "Payment verification failed",
      });
    }
  }
);

// CUSTOMER: Get Payment History
router.get(
  "/history",
  verifyToken,
  customerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const data = await payments()
        .find({ customerId: req.user!.id })
        .sort({ createdAt: -1 })
        .toArray();

      res.status(200).json({
        success: true,
        total: data.length,
        data,
      });
    } catch (error) {
      console.error("Payment history error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to fetch payment history",
      });
    }
  }
);

// MANAGER: Get verified payments & revenue for own bookings only
router.get(
  "/manager",
  verifyToken,
  managerOnly,
  async (req: AuthenticatedRequest, res) => {
    try {
      const managerBookings = await bookings()
        .find({ managerId: req.user!.id })
        .project({
          _id: 1,
          packageName: 1,
          eventDate: 1,
          customerId: 1,
          bookingStatus: 1,
          paymentStatus: 1,
          paidAt: 1,
        })
        .toArray();

      if (managerBookings.length === 0) {
        res.status(200).json({
          success: true,
          totalRevenue: 0,
          totalTransactions: 0,
          data: [],
        });
        return;
      }

      const bookingIds = managerBookings.map((b) => b._id);
      const bookingMap = new Map(
        managerBookings.map((b) => [String(b._id), b])
      );

      const verifiedPayments = await payments()
        .find({
          bookingId: { $in: bookingIds },
          paymentStatus: "Paid",
        })
        .sort({ createdAt: -1 })
        .toArray();

      const uniqueCustomerIds = Array.from(
        new Set(
          verifiedPayments
            .map((p) => p.customerId)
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
          const info = {
            name:
              typeof doc.name === "string" && doc.name.trim()
                ? doc.name.trim()
                : "Customer",
            email:
              typeof doc.email === "string" && doc.email.trim()
                ? doc.email.trim()
                : null,
          };
          if (doc._id) customerMap.set(String(doc._id), info);
          if (typeof doc.id === "string" && doc.id) {
            customerMap.set(doc.id, info);
          }
        }
      }

      let totalRevenue = 0;

      const data = verifiedPayments.map((payment) => {
        const numericAmount =
          typeof payment.amount === "number" && Number.isFinite(payment.amount)
            ? payment.amount
            : 0;
        totalRevenue += numericAmount;

        const booking = bookingMap.get(String(payment.bookingId));

        return {
          _id: payment._id,
          bookingId: payment.bookingId,
          packageName:
            typeof booking?.packageName === "string"
              ? booking.packageName
              : "Catering Package",
          eventDate: booking?.eventDate ?? null,
          amount: numericAmount,
          currency:
            typeof payment.currency === "string" ? payment.currency : "BDT",
          paymentIntentId:
            typeof payment.paymentIntentId === "string"
              ? payment.paymentIntentId
              : "",
          paymentStatus: "Paid",
          paidAt: booking?.paidAt ?? payment.createdAt ?? null,
          createdAt: payment.createdAt ?? null,
          customer:
            typeof payment.customerId === "string"
              ? customerMap.get(payment.customerId) ?? null
              : null,
        };
      });

      res.status(200).json({
        success: true,
        totalRevenue,
        totalTransactions: data.length,
        data,
      });
    } catch (error) {
      console.error("Manager payments error:", error);

      res.status(500).json({
        success: false,
        message: "Failed to fetch manager payment records",
      });
    }
  }
);

export default router;
