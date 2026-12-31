// src/services/shipping-label-service.ts

import { Shippo } from "shippo";
import {
  DistanceUnitEnum,
  WeightUnitEnum,
  LabelFileTypeEnum,
} from "shippo/models/components";

import { env } from "@/config/env";
import { logError } from "@/lib/utils/log";
import { classifyShippoFailure } from "@/lib/shipping/admin/provider-errors";
import type { ShippingIssue } from "@/lib/shipping/admin/contracts";

const shippo = new Shippo({
  apiKeyHeader: env.SHIPPO_API_TOKEN,
});

type ShippoClient = {
  shipments: { create(input: unknown): Promise<unknown> };
  rates: { get(rateId: string): Promise<unknown> };
  transactions: {
    create(input: unknown): Promise<unknown>;
    get?(id: string): Promise<unknown>;
  };
};

interface IAddress {
  name?: string | null;
  company?: string | null;
  street1: string;
  street2?: string | null;
  city: string;
  state: string;
  zip: string;
  country: string;
  phone?: string | null;
}

interface IParcel {
  length: number;
  width: number;
  height: number;
  weight: number; // ounces
}

export interface NormalizedRate {
  id: string;
  shipmentId: string;
  carrier: string;
  service: string;
  rate: string;
  currency: string;
  estimated_delivery_days: number | null;
}

export interface NormalizedShipment {
  id: string;
  rates: NormalizedRate[];
  issues?: ShippingIssue[];
}

export interface NormalizedTransaction {
  id: string | null;
  rateId: string | null;
  metadata: string | null;
  status: string;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  rate: string | null;
  currency: string | null;
  issues: ShippingIssue[];
}

// Type definitions for Shippo API responses
interface ShippoRate {
  objectId?: string;
  object_id?: string;
  provider?: string;
  carrier?: string;
  servicelevel?: {
    name?: string;
  };
  service?: string;
  amount?: string | number;
  rate?: string | number;
  currency?: string;
  estimatedDays?: number;
  estimated_days?: number;
  shipment?: string | { objectId?: string; object_id?: string };
}

interface ShippoShipment {
  objectId?: string;
  object_id?: string;
  rates?: ShippoRate[];
  messages?: unknown[];
}

interface ShippoTransaction {
  objectId?: string;
  object_id?: string;
  metadata?: string;
  status?: string;
  rate?:
    | string
    | {
        objectId?: string;
        object_id?: string;
        provider?: string;
        amount?: string | number;
        currency?: string;
      };
  provider?: string;
  amount?: string | number;
  currency?: string;
  trackingNumber?: string;
  tracking_number?: string;
  trackingUrlProvider?: string;
  tracking_url_provider?: string;
  labelUrl?: string;
  label_url?: string;
  messages?: Array<{ text?: string; code?: string }>;
}

export class ShippoService {
  constructor(private readonly client: ShippoClient = shippo) {}

  private toShippoAddress(address: IAddress) {
    const clean = (value?: string | null) => {
      const trimmed = (value ?? "").trim();
      return trimmed ? trimmed : undefined;
    };

    // Shippo requires name - fallback to company if name is empty
    const name = clean(address.name) || clean(address.company) || "";
    const company = clean(address.company);

    return {
      name: name, // Always provide name (use company as fallback)
      company: company,
      street1: address.street1,
      street2: address.street2 ?? undefined,
      city: address.city,
      state: address.state,
      zip: address.zip,
      country: address.country,
      phone: address.phone || "", // Don't use clean() for phone - ensure it's always a string for Shippo
    };
  }

  private toShippoParcel(parcel: IParcel) {
    const weightLb = parcel.weight / 16;

    return {
      length: String(parcel.length),
      width: String(parcel.width),
      height: String(parcel.height),
      distanceUnit: DistanceUnitEnum.In,
      weight: String(Number.isFinite(weightLb) && weightLb > 0 ? weightLb : 1),
      massUnit: WeightUnitEnum.Lb,
    };
  }

  private normalizeRate(rate: ShippoRate): NormalizedRate | null {
    const id = rate?.objectId ?? rate?.object_id ?? null;
    const shipmentId =
      typeof rate?.shipment === "string"
        ? rate.shipment
        : (rate?.shipment?.objectId ?? rate?.shipment?.object_id ?? null);
    if (!id || !shipmentId) {
      return null;
    }

    const carrier = rate?.provider ?? rate?.carrier ?? "Unknown";
    const service = rate?.servicelevel?.name ?? rate?.service ?? "Standard";
    const amount = rate?.amount ?? rate?.rate;
    const currency = rate?.currency;
    if (amount === null || amount === undefined || !currency) return null;
    const estimatedDays = rate?.estimatedDays ?? rate?.estimated_days ?? null;

    return {
      id: String(id),
      shipmentId: String(shipmentId),
      carrier: String(carrier),
      service: String(service),
      rate: String(amount),
      currency: String(currency),
      estimated_delivery_days: estimatedDays ? Number(estimatedDays) : null,
    };
  }

  async createShipment(
    fromAddress: IAddress,
    toAddress: IAddress,
    parcel: IParcel,
  ): Promise<NormalizedShipment> {
    try {
      const shipment = await this.client.shipments.create({
        addressFrom: this.toShippoAddress(fromAddress),
        addressTo: this.toShippoAddress(toAddress),
        parcels: [this.toShippoParcel(parcel)],
        async: false,
      });

      const shipmentData = shipment as unknown as ShippoShipment;
      const shipmentId = shipmentData?.objectId ?? shipmentData?.object_id;

      if (!shipmentId) {
        logError(new Error("Shippo shipment missing objectId"), {
          layer: "service",
          event: "shippo_shipment_no_id",
          shipmentKeys: shipmentData ? Object.keys(shipmentData) : [],
        });
        throw new Error(
          "Shippo shipment creation returned invalid response (missing ID)",
        );
      }

      const rawRates = shipmentData?.rates ?? [];
      const normalizedRates = rawRates
        .map((r) => this.normalizeRate(r))
        .filter((r): r is NormalizedRate => r !== null);

      return {
        id: String(shipmentId),
        issues:
          Array.isArray(shipmentData.messages) && shipmentData.messages.length
            ? classifyShippoFailure(shipmentData)
            : [],
        rates: normalizedRates,
      };
    } catch (error) {
      logError(new Error("Shippo shipment request failed"), {
        layer: "service",
        event: "shippo_create_shipment_failed",
      });
      throw error;
    }
  }

  async getRate(rateId: string): Promise<NormalizedRate> {
    const rate = await this.client.rates.get(rateId);
    const normalized = this.normalizeRate(rate as ShippoRate);
    if (!normalized) {
      throw new Error("Shippo rate returned invalid provenance");
    }
    return normalized;
  }

  private normalizeTransaction(txn: ShippoTransaction): NormalizedTransaction {
    const expanded = typeof txn.rate === "object" ? txn.rate : null;
    const amount = expanded?.amount ?? txn.amount ?? null;
    return {
      id: txn.objectId ?? txn.object_id ?? null,
      rateId:
        typeof txn.rate === "string"
          ? txn.rate
          : (expanded?.objectId ?? expanded?.object_id ?? null),
      metadata: txn.metadata ?? null,
      status: String(txn.status ?? "").toUpperCase(),
      carrier: expanded?.provider ?? txn.provider ?? null,
      trackingNumber: txn.trackingNumber ?? txn.tracking_number ?? null,
      trackingUrl: txn.trackingUrlProvider ?? txn.tracking_url_provider ?? null,
      labelUrl: txn.labelUrl ?? txn.label_url ?? null,
      rate: amount === null ? null : String(amount),
      currency: expanded?.currency ?? txn.currency ?? null,
      issues: txn.status?.toUpperCase() === "SUCCESS" ? [] : classifyShippoFailure(txn),
    };
  }
  async getTransaction(transactionId: string): Promise<NormalizedTransaction> {
    if (!this.client.transactions.get)
      throw new Error("Shippo transaction lookup unavailable");
    return this.normalizeTransaction(
      (await this.client.transactions.get(transactionId)) as ShippoTransaction,
    );
  }
  async purchaseLabel(rateId: string, metadata?: string): Promise<NormalizedTransaction> {
    try {
      const transaction = await this.client.transactions.create({
        rate: rateId,
        labelFileType: LabelFileTypeEnum.Pdf,
        async: false,
        ...(metadata ? { metadata } : {}),
      });

      const txn = transaction as unknown as ShippoTransaction;

      return this.normalizeTransaction(txn);
    } catch (error) {
      logError(new Error("Shippo label submission outcome unknown"), {
        layer: "service",
        event: "shippo_purchase_label_failed",
      });
      throw error;
    }
  }
}
