
import { Router } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { getDB } from "../config/db.js";
import {
  verifyToken,
  customerOnly,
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
          paymentStatus: "Unpaid",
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
          paymentStatus: "Unpaid",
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

export default router;
