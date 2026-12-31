export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      admin_invites: {
        Row: {
          accepted_by: string | null
          created_at: string
          created_by: string
          expires_at: string
          id: string
          role: string
          token_hash: string
          used_at: string | null
        }
        Insert: {
          accepted_by?: string | null
          created_at?: string
          created_by: string
          expires_at: string
          id?: string
          role: string
          token_hash: string
          used_at?: string | null
        }
        Update: {
          accepted_by?: string | null
          created_at?: string
          created_by?: string
          expires_at?: string
          id?: string
          role?: string
          token_hash?: string
          used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "admin_invites_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_invites_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_shipping_address_overrides: {
        Row: {
          address: Json
          created_by: string
          order_id: string
          updated_at: string
        }
        Insert: {
          address: Json
          created_by: string
          order_id: string
          updated_at?: string
        }
        Update: {
          address?: Json
          created_by?: string
          order_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_shipping_address_overrides_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_shipping_diagnostics: {
        Row: {
          actor_id: string
          created_at: string
          details: Json
          id: string
          order_id: string
          stage: string
        }
        Insert: {
          actor_id: string
          created_at?: string
          details: Json
          id?: string
          order_id: string
          stage: string
        }
        Update: {
          actor_id?: string
          created_at?: string
          details?: Json
          id?: string
          order_id?: string
          stage?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_shipping_diagnostics_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_shipping_label_attempts: {
        Row: {
          actor_id: string
          created_at: string
          evidence: Json | null
          id: string
          mail_snapshot: Json | null
          order_id: string
          quote_id: string
          rate_id: string
          state: string
          updated_at: string
        }
        Insert: {
          actor_id: string
          created_at?: string
          evidence?: Json | null
          id?: string
          mail_snapshot?: Json | null
          order_id: string
          quote_id: string
          rate_id: string
          state: string
          updated_at?: string
        }
        Update: {
          actor_id?: string
          created_at?: string
          evidence?: Json | null
          id?: string
          mail_snapshot?: Json | null
          order_id?: string
          quote_id?: string
          rate_id?: string
          state?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_shipping_label_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_shipping_label_attempts_quote_id_fkey"
            columns: ["quote_id"]
            isOneToOne: false
            referencedRelation: "admin_shipping_quotes"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_shipping_notification_orders: {
        Row: {
          notification_id: string
          order_id: string
        }
        Insert: {
          notification_id: string
          order_id: string
        }
        Update: {
          notification_id?: string
          order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_shipping_notification_orders_notification_id_fkey"
            columns: ["notification_id"]
            isOneToOne: false
            referencedRelation: "checkout_notification_outbox"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "admin_shipping_notification_orders_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_shipping_quotes: {
        Row: {
          actor_id: string
          carrier_config: Json
          context: Json
          created_at: string
          expires_at: string
          id: string
          order_id: string
          parcel: Json
          rate_ids: string[]
          shipment_id: string
        }
        Insert: {
          actor_id: string
          carrier_config: Json
          context: Json
          created_at?: string
          expires_at?: string
          id?: string
          order_id: string
          parcel: Json
          rate_ids: string[]
          shipment_id: string
        }
        Update: {
          actor_id?: string
          carrier_config?: Json
          context?: Json
          created_at?: string
          expires_at?: string
          id?: string
          order_id?: string
          parcel?: Json
          rate_ids?: string[]
          shipment_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_shipping_quotes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      analytics_consent_receipts: {
        Row: {
          consent_version: number
          current_accepted_at: string | null
          dataset_id: string
          granted_at: string
          receipt_id: string
          revoked_at: string | null
        }
        Insert: {
          consent_version?: number
          current_accepted_at?: string | null
          dataset_id: string
          granted_at?: string
          receipt_id?: string
          revoked_at?: string | null
        }
        Update: {
          consent_version?: number
          current_accepted_at?: string | null
          dataset_id?: string
          granted_at?: string
          receipt_id?: string
          revoked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "analytics_consent_receipts_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "analytics_datasets"
            referencedColumns: ["dataset_id"]
          },
        ]
      }
      analytics_datasets: {
        Row: {
          activated_at: string
          behavior_archive_cutoff: string | null
          dataset_id: string
          environment: string
          financial_source: string
          schema_version: number
        }
        Insert: {
          activated_at: string
          behavior_archive_cutoff?: string | null
          dataset_id: string
          environment: string
          financial_source?: string
          schema_version?: number
        }
        Update: {
          activated_at?: string
          behavior_archive_cutoff?: string | null
          dataset_id?: string
          environment?: string
          financial_source?: string
          schema_version?: number
        }
        Relationships: []
      }
      analytics_fact_versions: {
        Row: {
          dataset_id: string
          effective_at: string
          export_updated_at: string
          fact: Json
          fact_id: string
          kind: string
          recorded_at: string
          revision: number
        }
        Insert: {
          dataset_id: string
          effective_at: string
          export_updated_at?: string
          fact: Json
          fact_id: string
          kind: string
          recorded_at: string
          revision: number
        }
        Update: {
          dataset_id?: string
          effective_at?: string
          export_updated_at?: string
          fact?: Json
          fact_id?: string
          kind?: string
          recorded_at?: string
          revision?: number
        }
        Relationships: [
          {
            foreignKeyName: "analytics_fact_versions_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "analytics_datasets"
            referencedColumns: ["dataset_id"]
          },
        ]
      }
      analytics_order_context: {
        Row: {
          buyer_key: string | null
          dataset_id: string
          device: string | null
          discovery: Json | null
          line_snapshots: Json
          order_id: string
          order_snapshot: Json | null
          purchase_session: Json | null
          receipt_id: string | null
          session_id: string | null
          tracked_publication_id: string
          visitor_id: string | null
        }
        Insert: {
          buyer_key?: string | null
          dataset_id: string
          device?: string | null
          discovery?: Json | null
          line_snapshots: Json
          order_id: string
          order_snapshot?: Json | null
          purchase_session?: Json | null
          receipt_id?: string | null
          session_id?: string | null
          tracked_publication_id?: string
          visitor_id?: string | null
        }
        Update: {
          buyer_key?: string | null
          dataset_id?: string
          device?: string | null
          discovery?: Json | null
          line_snapshots?: Json
          order_id?: string
          order_snapshot?: Json | null
          purchase_session?: Json | null
          receipt_id?: string | null
          session_id?: string | null
          tracked_publication_id?: string
          visitor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "analytics_order_context_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "analytics_datasets"
            referencedColumns: ["dataset_id"]
          },
          {
            foreignKeyName: "analytics_order_context_dataset_id_receipt_id_fkey"
            columns: ["dataset_id", "receipt_id"]
            isOneToOne: false
            referencedRelation: "analytics_consent_receipts"
            referencedColumns: ["dataset_id", "receipt_id"]
          },
        ]
      }
      analytics_publication_outbox: {
        Row: {
          attempts: number
          dataset_id: string
          delivered_at: string | null
          fact_id: string
          failure_category: string | null
          id: string
          lease_expires_at: string | null
          lease_token: string | null
          next_attempt_at: string
          revision: number
          status: string
        }
        Insert: {
          attempts?: number
          dataset_id: string
          delivered_at?: string | null
          fact_id: string
          failure_category?: string | null
          id?: string
          lease_expires_at?: string | null
          lease_token?: string | null
          next_attempt_at?: string
          revision: number
          status?: string
        }
        Update: {
          attempts?: number
          dataset_id?: string
          delivered_at?: string | null
          fact_id?: string
          failure_category?: string | null
          id?: string
          lease_expires_at?: string | null
          lease_token?: string | null
          next_attempt_at?: string
          revision?: number
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "analytics_publication_outbox_dataset_id_fact_id_revision_fkey"
            columns: ["dataset_id", "fact_id", "revision"]
            isOneToOne: true
            referencedRelation: "analytics_fact_versions"
            referencedColumns: ["dataset_id", "fact_id", "revision"]
          },
        ]
      }
      checkout_dependency_leases: {
        Row: {
          dependency: string
          lease_expires_at: string | null
          lease_token: string | null
          slot: number
        }
        Insert: {
          dependency: string
          lease_expires_at?: string | null
          lease_token?: string | null
          slot: number
        }
        Update: {
          dependency?: string
          lease_expires_at?: string | null
          lease_token?: string | null
          slot?: number
        }
        Relationships: []
      }
      checkout_financial_facts: {
        Row: {
          amount_cents: number
          currency: string
          kind: string
          order_id: string
          payment_id: string
          provider_id: string
          provider_time: string
          provider_version: string
          status: string
        }
        Insert: {
          amount_cents: number
          currency: string
          kind: string
          order_id: string
          payment_id: string
          provider_id: string
          provider_time: string
          provider_version: string
          status: string
        }
        Update: {
          amount_cents?: number
          currency?: string
          kind?: string
          order_id?: string
          payment_id?: string
          provider_id?: string
          provider_time?: string
          provider_version?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "checkout_financial_facts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      checkout_notification_outbox: {
        Row: {
          attempts: number
          created_at: string
          delivery_failures: number
          event_key: string
          handoff_started_at: string | null
          id: string
          kind: string
          lease_expires_at: string | null
          lease_token: string | null
          next_attempt_at: string
          order_id: string
          payload: Json
          smtp_phase: string | null
          smtp_reply: number | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          delivery_failures?: number
          event_key: string
          handoff_started_at?: string | null
          id?: string
          kind: string
          lease_expires_at?: string | null
          lease_token?: string | null
          next_attempt_at?: string
          order_id: string
          payload?: Json
          smtp_phase?: string | null
          smtp_reply?: number | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          delivery_failures?: number
          event_key?: string
          handoff_started_at?: string | null
          id?: string
          kind?: string
          lease_expires_at?: string | null
          lease_token?: string | null
          next_attempt_at?: string
          order_id?: string
          payload?: Json
          smtp_phase?: string | null
          smtp_reply?: number | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "checkout_notification_outbox_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "checkout_notification_outbox_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      checkout_operational_controls: {
        Row: {
          pause_new_checkouts: boolean
          pause_payment_dispatch: boolean
          singleton: boolean
        }
        Insert: {
          pause_new_checkouts?: boolean
          pause_payment_dispatch?: boolean
          singleton?: boolean
        }
        Update: {
          pause_new_checkouts?: boolean
          pause_payment_dispatch?: boolean
          singleton?: boolean
        }
        Relationships: []
      }
      checkout_payment_attempt_history: {
        Row: {
          attempt_id: string
          id: number
          reason: string
          recorded_at: string
          state: string
          verified_facts: Json | null
        }
        Insert: {
          attempt_id: string
          id?: never
          reason: string
          recorded_at?: string
          state: string
          verified_facts?: Json | null
        }
        Update: {
          attempt_id?: string
          id?: never
          reason?: string
          recorded_at?: string
          state?: string
          verified_facts?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "checkout_payment_attempt_history_attempt_id_fkey"
            columns: ["attempt_id"]
            isOneToOne: false
            referencedRelation: "checkout_payment_attempts"
            referencedColumns: ["id"]
          },
        ]
      }
      checkout_payment_attempts: {
        Row: {
          amount_cents: number
          cart_hash: string | null
          created_at: string
          currency: string
          device_session_id: string | null
          dispatched_at: string | null
          id: string
          method: string
          order_id: string
          owner_key: string
          provider_payment_id: string | null
          reason: string | null
          request_digest: string | null
          sequence: number
          source_digest: string | null
          square_idempotency_key: string
          square_order_id: string | null
          state: string
          terminal_capture: Json | null
          updated_at: string
        }
        Insert: {
          amount_cents: number
          cart_hash?: string | null
          created_at?: string
          currency: string
          device_session_id?: string | null
          dispatched_at?: string | null
          id?: string
          method: string
          order_id: string
          owner_key: string
          provider_payment_id?: string | null
          reason?: string | null
          request_digest?: string | null
          sequence: number
          source_digest?: string | null
          square_idempotency_key?: string
          square_order_id?: string | null
          state: string
          terminal_capture?: Json | null
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          cart_hash?: string | null
          created_at?: string
          currency?: string
          device_session_id?: string | null
          dispatched_at?: string | null
          id?: string
          method?: string
          order_id?: string
          owner_key?: string
          provider_payment_id?: string | null
          reason?: string | null
          request_digest?: string | null
          sequence?: number
          source_digest?: string | null
          square_idempotency_key?: string
          square_order_id?: string | null
          state?: string
          terminal_capture?: Json | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "checkout_payment_attempts_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      checkout_recovery_jobs: {
        Row: {
          attempts: number
          event_id: string | null
          id: string
          kind: string
          lease_expires_at: string | null
          lease_token: string | null
          next_attempt_at: string
          order_id: string | null
          reason: string | null
          status: string
          unique_key: string
          unresolved_observations: number
        }
        Insert: {
          attempts?: number
          event_id?: string | null
          id?: string
          kind: string
          lease_expires_at?: string | null
          lease_token?: string | null
          next_attempt_at: string
          order_id?: string | null
          reason?: string | null
          status?: string
          unique_key: string
          unresolved_observations?: number
        }
        Update: {
          attempts?: number
          event_id?: string | null
          id?: string
          kind?: string
          lease_expires_at?: string | null
          lease_token?: string | null
          next_attempt_at?: string
          order_id?: string | null
          reason?: string | null
          status?: string
          unique_key?: string
          unresolved_observations?: number
        }
        Relationships: [
          {
            foreignKeyName: "checkout_recovery_jobs_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: true
            referencedRelation: "square_webhook_events"
            referencedColumns: ["square_event_id"]
          },
          {
            foreignKeyName: "checkout_recovery_jobs_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      checkout_worker_heartbeats: {
        Row: {
          completed_at: string
          worker: string
        }
        Insert: {
          completed_at: string
          worker: string
        }
        Update: {
          completed_at?: string
          worker?: string
        }
        Relationships: []
      }
      contact_messages: {
        Row: {
          created_at: string
          email: string
          id: string
          message: string
          name: string | null
          source: string | null
          subject: string | null
          user_id: string | null
        }
        Insert: {
          created_at?: string
          email: string
          id?: string
          message: string
          name?: string | null
          source?: string | null
          subject?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          message?: string
          name?: string | null
          source?: string | null
          subject?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contact_messages_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      email_audit_log: {
        Row: {
          delivered_at: string | null
          delivery_status: string
          email_type: string
          html_snapshot: string | null
          id: string
          message_id: string | null
          notification_id: string | null
          opened_at: string | null
          order_id: string | null
          plain_text_snapshot: string | null
          recipient_email: string
          sent_at: string
          subject: string | null
          tenant_id: string
        }
        Insert: {
          delivered_at?: string | null
          delivery_status?: string
          email_type: string
          html_snapshot?: string | null
          id?: string
          message_id?: string | null
          notification_id?: string | null
          opened_at?: string | null
          order_id?: string | null
          plain_text_snapshot?: string | null
          recipient_email: string
          sent_at?: string
          subject?: string | null
          tenant_id: string
        }
        Update: {
          delivered_at?: string | null
          delivery_status?: string
          email_type?: string
          html_snapshot?: string | null
          id?: string
          message_id?: string | null
          notification_id?: string | null
          opened_at?: string | null
          order_id?: string | null
          plain_text_snapshot?: string | null
          recipient_email?: string
          sent_at?: string
          subject?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_audit_log_notification_id_fkey"
            columns: ["notification_id"]
            isOneToOne: false
            referencedRelation: "checkout_notification_outbox"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_audit_log_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_audit_log_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      featured_items: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          product_id: string
          sort_order: number
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          product_id: string
          sort_order?: number
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          product_id?: string
          sort_order?: number
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "featured_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "featured_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_reservations: {
        Row: {
          consumed_at: string | null
          created_at: string
          expires_at: string
          id: string
          order_id: string
          quantity: number
          released_at: string | null
          status: string
          tenant_id: string
          updated_at: string
          variant_id: string
        }
        Insert: {
          consumed_at?: string | null
          created_at?: string
          expires_at: string
          id?: string
          order_id: string
          quantity: number
          released_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          variant_id: string
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          order_id?: string
          quantity?: number
          released_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          variant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_reservations_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_reservations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_reservations_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "product_variants"
            referencedColumns: ["id"]
          },
        ]
      }
      order_access_tokens: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          last_used_at: string | null
          order_id: string
          token_hash: string
        }
        Insert: {
          created_at?: string
          expires_at: string
          id?: string
          last_used_at?: string | null
          order_id: string
          token_hash: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          last_used_at?: string | null
          order_id?: string
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_access_tokens_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_billing: {
        Row: {
          city: string | null
          country: string | null
          created_at: string | null
          id: string
          line1: string | null
          line2: string | null
          name: string | null
          order_id: string
          phone: string | null
          postal_code: string | null
          state: string | null
        }
        Insert: {
          city?: string | null
          country?: string | null
          created_at?: string | null
          id?: string
          line1?: string | null
          line2?: string | null
          name?: string | null
          order_id: string
          phone?: string | null
          postal_code?: string | null
          state?: string | null
        }
        Update: {
          city?: string | null
          country?: string | null
          created_at?: string | null
          id?: string
          line1?: string | null
          line2?: string | null
          name?: string | null
          order_id?: string
          phone?: string | null
          postal_code?: string | null
          state?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_billing_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_events: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          message: string | null
          order_id: string
          type: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          message?: string | null
          order_id: string
          type: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          message?: string | null
          order_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_events_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_events_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_items: {
        Row: {
          brand: string | null
          category: string | null
          condition: string | null
          created_at: string | null
          id: string
          line_total: number
          model: string | null
          order_id: string
          pricing_snapshot: Json | null
          product_id: string | null
          product_name: string | null
          quantity: number
          refund_amount: number | null
          refunded_at: string | null
          size_label: string | null
          unit_cost: number | null
          unit_price: number
          variant_id: string | null
          variant_sku: string | null
        }
        Insert: {
          brand?: string | null
          category?: string | null
          condition?: string | null
          created_at?: string | null
          id?: string
          line_total: number
          model?: string | null
          order_id: string
          pricing_snapshot?: Json | null
          product_id?: string | null
          product_name?: string | null
          quantity: number
          refund_amount?: number | null
          refunded_at?: string | null
          size_label?: string | null
          unit_cost?: number | null
          unit_price: number
          variant_id?: string | null
          variant_sku?: string | null
        }
        Update: {
          brand?: string | null
          category?: string | null
          condition?: string | null
          created_at?: string | null
          id?: string
          line_total?: number
          model?: string | null
          order_id?: string
          pricing_snapshot?: Json | null
          product_id?: string | null
          product_name?: string | null
          quantity?: number
          refund_amount?: number | null
          refunded_at?: string | null
          size_label?: string | null
          unit_cost?: number | null
          unit_price?: number
          variant_id?: string | null
          variant_sku?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_items_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "product_variants"
            referencedColumns: ["id"]
          },
        ]
      }
      order_shipping: {
        Row: {
          city: string | null
          country: string | null
          created_at: string | null
          id: string
          line1: string | null
          line2: string | null
          name: string | null
          order_id: string
          phone: string | null
          postal_code: string | null
          square_synced_at: string | null
          state: string | null
        }
        Insert: {
          city?: string | null
          country?: string | null
          created_at?: string | null
          id?: string
          line1?: string | null
          line2?: string | null
          name?: string | null
          order_id: string
          phone?: string | null
          postal_code?: string | null
          square_synced_at?: string | null
          state?: string | null
        }
        Update: {
          city?: string | null
          country?: string | null
          created_at?: string | null
          id?: string
          line1?: string | null
          line2?: string | null
          name?: string | null
          order_id?: string
          phone?: string | null
          postal_code?: string | null
          square_synced_at?: string | null
          state?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_shipping_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          actual_shipping_cost_cents: number | null
          cart_hash: string | null
          checkout_attempt_guarded: boolean
          checkout_expiry_marked_at: string | null
          checkout_financial_review: string | null
          checkout_guest_context_hash: string | null
          checkout_protection_evidence: Json
          created_at: string | null
          currency: string | null
          customer_state: string | null
          expires_at: string | null
          failure_reason: string | null
          fulfillment: string | null
          fulfillment_status: string | null
          guest_email: string | null
          id: string
          idempotency_key: string | null
          label_created_at: string | null
          label_created_by: string | null
          label_url: string | null
          payment_transaction_id: string | null
          pickup_instructions: string | null
          pickup_location_id: string | null
          pickup_name: string | null
          pickup_phone: string | null
          refund_amount: number | null
          refunded_at: string | null
          shipped_at: string | null
          shipping: number
          shipping_carrier: string | null
          shipping_group_order_count: number
          shipping_revision: number
          ships_with_order_id: string | null
          square_order_id: string | null
          square_order_version: number | null
          status: string | null
          subtotal: number
          tax_amount: number | null
          tax_calculation_id: string | null
          tenant_id: string | null
          total: number
          tracking_number: string | null
          tracking_url: string | null
          updated_at: string | null
          user_id: string | null
        }
        Insert: {
          actual_shipping_cost_cents?: number | null
          cart_hash?: string | null
          checkout_attempt_guarded?: boolean
          checkout_expiry_marked_at?: string | null
          checkout_financial_review?: string | null
          checkout_guest_context_hash?: string | null
          checkout_protection_evidence?: Json
          created_at?: string | null
          currency?: string | null
          customer_state?: string | null
          expires_at?: string | null
          failure_reason?: string | null
          fulfillment?: string | null
          fulfillment_status?: string | null
          guest_email?: string | null
          id?: string
          idempotency_key?: string | null
          label_created_at?: string | null
          label_created_by?: string | null
          label_url?: string | null
          payment_transaction_id?: string | null
          pickup_instructions?: string | null
          pickup_location_id?: string | null
          pickup_name?: string | null
          pickup_phone?: string | null
          refund_amount?: number | null
          refunded_at?: string | null
          shipped_at?: string | null
          shipping: number
          shipping_carrier?: string | null
          shipping_group_order_count?: number
          shipping_revision?: number
          ships_with_order_id?: string | null
          square_order_id?: string | null
          square_order_version?: number | null
          status?: string | null
          subtotal: number
          tax_amount?: number | null
          tax_calculation_id?: string | null
          tenant_id?: string | null
          total: number
          tracking_number?: string | null
          tracking_url?: string | null
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          actual_shipping_cost_cents?: number | null
          cart_hash?: string | null
          checkout_attempt_guarded?: boolean
          checkout_expiry_marked_at?: string | null
          checkout_financial_review?: string | null
          checkout_guest_context_hash?: string | null
          checkout_protection_evidence?: Json
          created_at?: string | null
          currency?: string | null
          customer_state?: string | null
          expires_at?: string | null
          failure_reason?: string | null
          fulfillment?: string | null
          fulfillment_status?: string | null
          guest_email?: string | null
          id?: string
          idempotency_key?: string | null
          label_created_at?: string | null
          label_created_by?: string | null
          label_url?: string | null
          payment_transaction_id?: string | null
          pickup_instructions?: string | null
          pickup_location_id?: string | null
          pickup_name?: string | null
          pickup_phone?: string | null
          refund_amount?: number | null
          refunded_at?: string | null
          shipped_at?: string | null
          shipping?: number
          shipping_carrier?: string | null
          shipping_group_order_count?: number
          shipping_revision?: number
          ships_with_order_id?: string | null
          square_order_id?: string | null
          square_order_version?: number | null
          status?: string | null
          subtotal?: number
          tax_amount?: number | null
          tax_calculation_id?: string | null
          tenant_id?: string | null
          total?: number
          tracking_number?: string | null
          tracking_url?: string | null
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "orders_label_created_by_fkey"
            columns: ["label_created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_ships_with_order_id_fkey"
            columns: ["ships_with_order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_transactions: {
        Row: {
          amount_authorized: number | null
          amount_captured: number | null
          amount_requested: number
          avs_result_code: string | null
          billing_address: string | null
          billing_city: string | null
          billing_country: string | null
          billing_name: string | null
          billing_phone: string | null
          billing_state: string | null
          billing_zip: string | null
          card_expiry_month: number | null
          card_expiry_year: number | null
          card_last4: string | null
          card_type: string | null
          created_at: string
          currency: string
          customer_email: string | null
          customer_ip: string | null
          cvv2_result_code: string | null
          id: string
          order_id: string
          payment_method: string | null
          square_payment_id: string | null
          tenant_id: string | null
          three_ds_status: string | null
          updated_at: string
        }
        Insert: {
          amount_authorized?: number | null
          amount_captured?: number | null
          amount_requested: number
          avs_result_code?: string | null
          billing_address?: string | null
          billing_city?: string | null
          billing_country?: string | null
          billing_name?: string | null
          billing_phone?: string | null
          billing_state?: string | null
          billing_zip?: string | null
          card_expiry_month?: number | null
          card_expiry_year?: number | null
          card_last4?: string | null
          card_type?: string | null
          created_at?: string
          currency?: string
          customer_email?: string | null
          customer_ip?: string | null
          cvv2_result_code?: string | null
          id?: string
          order_id: string
          payment_method?: string | null
          square_payment_id?: string | null
          tenant_id?: string | null
          three_ds_status?: string | null
          updated_at?: string
        }
        Update: {
          amount_authorized?: number | null
          amount_captured?: number | null
          amount_requested?: number
          avs_result_code?: string | null
          billing_address?: string | null
          billing_city?: string | null
          billing_country?: string | null
          billing_name?: string | null
          billing_phone?: string | null
          billing_state?: string | null
          billing_zip?: string | null
          card_expiry_month?: number | null
          card_expiry_year?: number | null
          card_last4?: string | null
          card_type?: string | null
          created_at?: string
          currency?: string
          customer_email?: string | null
          customer_ip?: string | null
          cvv2_result_code?: string | null
          id?: string
          order_id?: string
          payment_method?: string | null
          square_payment_id?: string | null
          tenant_id?: string | null
          three_ds_status?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_transactions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_transactions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      product_images: {
        Row: {
          id: string
          is_primary: boolean
          product_id: string
          sort_order: number
          url: string
        }
        Insert: {
          id?: string
          is_primary?: boolean
          product_id: string
          sort_order?: number
          url: string
        }
        Update: {
          id?: string
          is_primary?: boolean
          product_id?: string
          sort_order?: number
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_images_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_variants: {
        Row: {
          created_at: string
          id: string
          product_id: string
          sale_price_cents: number
          size_id: string
          sku: string
          sort_order: number
          stock: number
          tenant_id: string
          unit_cost_cents: number
          unit_cost_recorded: boolean
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          product_id: string
          sale_price_cents: number
          size_id: string
          sku: string
          sort_order?: number
          stock?: number
          tenant_id: string
          unit_cost_cents?: number
          unit_cost_recorded?: boolean
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          product_id?: string
          sale_price_cents?: number
          size_id?: string
          sku?: string
          sort_order?: number
          stock?: number
          tenant_id?: string
          unit_cost_cents?: number
          unit_cost_recorded?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_variants_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_variants_size_id_fkey"
            columns: ["size_id"]
            isOneToOne: false
            referencedRelation: "tag_sizes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_variants_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          archived_at: string | null
          brand_id: string
          category: string
          condition: string
          created_at: string
          description: string | null
          go_live_at: string
          id: string
          is_active: boolean
          is_out_of_stock: boolean
          model_id: string | null
          name: string
          product_created_at: string
          product_updated_at: string
          shipping_price_cents: number | null
          size_type: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          brand_id: string
          category: string
          condition: string
          created_at?: string
          description?: string | null
          go_live_at?: string
          id?: string
          is_active?: boolean
          is_out_of_stock?: boolean
          model_id?: string | null
          name: string
          product_created_at?: string
          product_updated_at?: string
          shipping_price_cents?: number | null
          size_type?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          brand_id?: string
          category?: string
          condition?: string
          created_at?: string
          description?: string | null
          go_live_at?: string
          id?: string
          is_active?: boolean
          is_out_of_stock?: boolean
          model_id?: string | null
          name?: string
          product_created_at?: string
          product_updated_at?: string
          shipping_price_cents?: number | null
          size_type?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_brand_id_fkey"
            columns: ["brand_id"]
            isOneToOne: false
            referencedRelation: "tag_brands"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_model_brand_fkey"
            columns: ["model_id", "brand_id"]
            isOneToOne: false
            referencedRelation: "tag_models"
            referencedColumns: ["id", "brand_id"]
          },
          {
            foreignKeyName: "products_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string | null
          email: string | null
          full_name: string | null
          id: string
          is_primary_admin: boolean
          role: string | null
          tenant_id: string | null
        }
        Insert: {
          created_at?: string | null
          email?: string | null
          full_name?: string | null
          id: string
          is_primary_admin?: boolean
          role?: string | null
          tenant_id?: string | null
        }
        Update: {
          created_at?: string | null
          email?: string | null
          full_name?: string | null
          id?: string
          is_primary_admin?: boolean
          role?: string | null
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shipping_carriers: {
        Row: {
          created_at: string
          enabled_carriers: string[]
          id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          enabled_carriers?: string[]
          id?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          enabled_carriers?: string[]
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      shipping_defaults: {
        Row: {
          category: string
          created_at: string | null
          default_height_in: number
          default_length_in: number
          default_weight_oz: number
          default_width_in: number
          id: string
          shipping_cost_cents: number
          tenant_id: string | null
          updated_at: string | null
        }
        Insert: {
          category: string
          created_at?: string | null
          default_height_in: number
          default_length_in: number
          default_weight_oz: number
          default_width_in: number
          id?: string
          shipping_cost_cents?: number
          tenant_id?: string | null
          updated_at?: string | null
        }
        Update: {
          category?: string
          created_at?: string | null
          default_height_in?: number
          default_length_in?: number
          default_weight_oz?: number
          default_width_in?: number
          id?: string
          shipping_cost_cents?: number
          tenant_id?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      shipping_origins: {
        Row: {
          city: string
          company: string | null
          country: string
          created_at: string
          id: string
          line1: string
          line2: string | null
          name: string
          phone: string | null
          postal_code: string
          state: string
          updated_at: string
        }
        Insert: {
          city: string
          company?: string | null
          country: string
          created_at?: string
          id?: string
          line1: string
          line2?: string | null
          name: string
          phone?: string | null
          postal_code: string
          state: string
          updated_at?: string
        }
        Update: {
          city?: string
          company?: string | null
          country?: string
          created_at?: string
          id?: string
          line1?: string
          line2?: string | null
          name?: string
          phone?: string | null
          postal_code?: string
          state?: string
          updated_at?: string
        }
        Relationships: []
      }
      shipping_profiles: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          city: string | null
          country: string | null
          full_name: string | null
          phone: string | null
          postal_code: string | null
          state: string | null
          tenant_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          country?: string | null
          full_name?: string | null
          phone?: string | null
          postal_code?: string | null
          state?: string | null
          tenant_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          country?: string | null
          full_name?: string | null
          phone?: string | null
          postal_code?: string | null
          state?: string | null
          tenant_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shipping_profiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      specialty_campaigns: {
        Row: {
          created_at: string
          enabled: boolean
          id: string
          identity_key_fingerprint: string | null
          normalization_version: number
          revision: number
          slug: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          id?: string
          identity_key_fingerprint?: string | null
          normalization_version?: number
          revision?: number
          slug: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          enabled?: boolean
          id?: string
          identity_key_fingerprint?: string | null
          normalization_version?: number
          revision?: number
          slug?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      specialty_claim_attempts: {
        Row: {
          attempt_id: string
          campaign_id: string
          claim_id: string | null
          created_at: string
          input_hash: string
          payload_hash: string
          product_id: string
          recovery_hash: string
          result: Json
        }
        Insert: {
          attempt_id: string
          campaign_id: string
          claim_id?: string | null
          created_at?: string
          input_hash: string
          payload_hash: string
          product_id: string
          recovery_hash: string
          result: Json
        }
        Update: {
          attempt_id?: string
          campaign_id?: string
          claim_id?: string | null
          created_at?: string
          input_hash?: string
          payload_hash?: string
          product_id?: string
          recovery_hash?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "specialty_claim_attempts_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "specialty_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "specialty_claim_attempts_claim_id_fkey"
            columns: ["claim_id"]
            isOneToOne: false
            referencedRelation: "specialty_claims"
            referencedColumns: ["id"]
          },
        ]
      }
      specialty_claim_status_audit: {
        Row: {
          actor_id: string
          changed_at: string
          claim_id: string
          id: string
          new_status: string
          previous_status: string
          revision: number
        }
        Insert: {
          actor_id: string
          changed_at?: string
          claim_id: string
          id?: string
          new_status: string
          previous_status: string
          revision: number
        }
        Update: {
          actor_id?: string
          changed_at?: string
          claim_id?: string
          id?: string
          new_status?: string
          previous_status?: string
          revision?: number
        }
        Relationships: [
          {
            foreignKeyName: "specialty_claim_status_audit_claim_id_fkey"
            columns: ["claim_id"]
            isOneToOne: false
            referencedRelation: "specialty_claims"
            referencedColumns: ["id"]
          },
        ]
      }
      specialty_claims: {
        Row: {
          accepted_at: string
          address_key: string
          campaign_id: string
          decision_ordinal: number
          eligibility_address: Json
          follow_up_status: string
          id: string
          instagram_handle: string
          instagram_key: string
          instructions: string
          product_id: string
          product_image_url: string | null
          product_name: string
          revision: number
          updated_at: string
          updated_by: string | null
          variant_id: string
        }
        Insert: {
          accepted_at?: string
          address_key: string
          campaign_id: string
          decision_ordinal: number
          eligibility_address: Json
          follow_up_status?: string
          id?: string
          instagram_handle: string
          instagram_key: string
          instructions: string
          product_id: string
          product_image_url?: string | null
          product_name: string
          revision?: number
          updated_at?: string
          updated_by?: string | null
          variant_id: string
        }
        Update: {
          accepted_at?: string
          address_key?: string
          campaign_id?: string
          decision_ordinal?: number
          eligibility_address?: Json
          follow_up_status?: string
          id?: string
          instagram_handle?: string
          instagram_key?: string
          instructions?: string
          product_id?: string
          product_image_url?: string | null
          product_name?: string
          revision?: number
          updated_at?: string
          updated_by?: string | null
          variant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "specialty_claims_campaign_id_product_id_variant_id_fkey"
            columns: ["campaign_id", "product_id", "variant_id"]
            isOneToOne: false
            referencedRelation: "specialty_product_config"
            referencedColumns: ["campaign_id", "product_id", "variant_id"]
          },
        ]
      }
      specialty_product_config: {
        Row: {
          campaign_id: string
          created_at: string
          created_by: string
          decision_ordinal: number
          initial_quantity: number
          product_id: string
          revision: number
          updated_at: string
          updated_by: string
          variant_id: string
          winning_instructions: string | null
        }
        Insert: {
          campaign_id: string
          created_at?: string
          created_by: string
          decision_ordinal?: number
          initial_quantity: number
          product_id: string
          revision?: number
          updated_at?: string
          updated_by: string
          variant_id: string
          winning_instructions?: string | null
        }
        Update: {
          campaign_id?: string
          created_at?: string
          created_by?: string
          decision_ordinal?: number
          initial_quantity?: number
          product_id?: string
          revision?: number
          updated_at?: string
          updated_by?: string
          variant_id?: string
          winning_instructions?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "specialty_product_config_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "specialty_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "specialty_product_config_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: true
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "specialty_product_config_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: true
            referencedRelation: "product_variants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_disputes: {
        Row: {
          amount_cents: number
          currency: string
          due_at: string | null
          order_id: string
          provider_updated_at: string | null
          reason: string
          square_created_at: string | null
          square_dispute_id: string
          square_payment_id: string
          state: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          amount_cents: number
          currency: string
          due_at?: string | null
          order_id: string
          provider_updated_at?: string | null
          reason: string
          square_created_at?: string | null
          square_dispute_id: string
          square_payment_id: string
          state: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          currency?: string
          due_at?: string | null
          order_id?: string
          provider_updated_at?: string | null
          reason?: string
          square_created_at?: string | null
          square_dispute_id?: string
          square_payment_id?: string
          state?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "square_disputes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "square_disputes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_refunds: {
        Row: {
          amount_cents: number
          checkout_status_conflict: boolean
          currency: string
          order_id: string
          reason: string | null
          square_created_at: string | null
          square_payment_id: string
          square_refund_id: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          amount_cents: number
          checkout_status_conflict?: boolean
          currency: string
          order_id: string
          reason?: string | null
          square_created_at?: string | null
          square_payment_id: string
          square_refund_id: string
          status: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          checkout_status_conflict?: boolean
          currency?: string
          order_id?: string
          reason?: string | null
          square_created_at?: string | null
          square_payment_id?: string
          square_refund_id?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "square_refunds_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "square_refunds_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_webhook_events: {
        Row: {
          event_data: Json
          event_type: string
          location_id: string | null
          merchant_id: string | null
          payload_sha256: string
          processed_at: string | null
          received_at: string
          recovery_receipt: boolean
          square_created_at: string | null
          square_event_id: string
        }
        Insert: {
          event_data?: Json
          event_type: string
          location_id?: string | null
          merchant_id?: string | null
          payload_sha256: string
          processed_at?: string | null
          received_at?: string
          recovery_receipt?: boolean
          square_created_at?: string | null
          square_event_id: string
        }
        Update: {
          event_data?: Json
          event_type?: string
          location_id?: string | null
          merchant_id?: string | null
          payload_sha256?: string
          processed_at?: string | null
          received_at?: string
          recovery_receipt?: boolean
          square_created_at?: string | null
          square_event_id?: string
        }
        Relationships: []
      }
      state_sales_tracking: {
        Row: {
          created_at: string
          id: string
          month: number
          state_code: string
          tax_collected: number
          taxable_sales: number
          tenant_id: string
          total_sales: number
          transaction_count: number
          updated_at: string
          year: number
        }
        Insert: {
          created_at?: string
          id?: string
          month: number
          state_code: string
          tax_collected?: number
          taxable_sales?: number
          tenant_id: string
          total_sales?: number
          transaction_count?: number
          updated_at?: string
          year: number
        }
        Update: {
          created_at?: string
          id?: string
          month?: number
          state_code?: string
          tax_collected?: number
          taxable_sales?: number
          tenant_id?: string
          total_sales?: number
          transaction_count?: number
          updated_at?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "state_sales_tracking_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tag_aliases: {
        Row: {
          alias_label: string
          alias_normalized: string
          brand_id: string | null
          created_at: string
          entity_type: string
          id: string
          is_active: boolean
          model_id: string | null
          priority: number
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          alias_label: string
          alias_normalized: string
          brand_id?: string | null
          created_at?: string
          entity_type: string
          id?: string
          is_active?: boolean
          model_id?: string | null
          priority?: number
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          alias_label?: string
          alias_normalized?: string
          brand_id?: string | null
          created_at?: string
          entity_type?: string
          id?: string
          is_active?: boolean
          model_id?: string | null
          priority?: number
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tag_aliases_brand_id_fkey"
            columns: ["brand_id"]
            isOneToOne: false
            referencedRelation: "tag_brands"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tag_aliases_model_id_fkey"
            columns: ["model_id"]
            isOneToOne: false
            referencedRelation: "tag_models"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tag_aliases_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tag_brands: {
        Row: {
          canonical_label: string
          created_at: string
          id: string
          is_active: boolean
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          canonical_label: string
          created_at?: string
          id?: string
          is_active?: boolean
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          canonical_label?: string
          created_at?: string
          id?: string
          is_active?: boolean
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tag_brands_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tag_candidates: {
        Row: {
          created_at: string
          created_by: string | null
          entity_type: string
          id: string
          normalized_text: string
          parent_brand_id: string | null
          raw_text: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          entity_type: string
          id?: string
          normalized_text: string
          parent_brand_id?: string | null
          raw_text: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          entity_type?: string
          id?: string
          normalized_text?: string
          parent_brand_id?: string | null
          raw_text?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tag_candidates_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tag_candidates_parent_brand_id_fkey"
            columns: ["parent_brand_id"]
            isOneToOne: false
            referencedRelation: "tag_brands"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tag_candidates_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tag_models: {
        Row: {
          brand_id: string
          canonical_label: string
          created_at: string
          id: string
          is_active: boolean
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          brand_id: string
          canonical_label: string
          created_at?: string
          id?: string
          is_active?: boolean
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          brand_id?: string
          canonical_label?: string
          created_at?: string
          id?: string
          is_active?: boolean
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tag_models_brand_id_fkey"
            columns: ["brand_id"]
            isOneToOne: false
            referencedRelation: "tag_brands"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tag_models_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tag_sizes: {
        Row: {
          canonical_label: string
          created_at: string
          id: string
          is_active: boolean
          size_type: string
          sort_order: number
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          canonical_label: string
          created_at?: string
          id?: string
          is_active?: boolean
          size_type: string
          sort_order?: number
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          canonical_label?: string
          created_at?: string
          id?: string
          is_active?: boolean
          size_type?: string
          sort_order?: number
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tag_sizes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_store_access_settings: {
        Row: {
          checkout_lock_enabled: boolean
          checkout_lock_message: string
          created_at: string
          id: string
          site_lock_enabled: boolean
          site_unlock_at: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          checkout_lock_enabled?: boolean
          checkout_lock_message?: string
          created_at?: string
          id?: string
          site_lock_enabled?: boolean
          site_unlock_at?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          checkout_lock_enabled?: boolean
          checkout_lock_message?: string
          created_at?: string
          id?: string
          site_lock_enabled?: boolean
          site_unlock_at?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_store_access_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          created_at: string | null
          id: string
          name: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          name: string
        }
        Update: {
          created_at?: string | null
          id?: string
          name?: string
        }
        Relationships: []
      }
      user_addresses: {
        Row: {
          city: string | null
          country: string | null
          created_at: string | null
          id: string
          line1: string | null
          line2: string | null
          name: string | null
          phone: string | null
          postal_code: string | null
          state: string | null
          updated_at: string | null
          user_id: string
        }
        Insert: {
          city?: string | null
          country?: string | null
          created_at?: string | null
          id?: string
          line1?: string | null
          line2?: string | null
          name?: string | null
          phone?: string | null
          postal_code?: string | null
          state?: string | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          city?: string | null
          country?: string | null
          created_at?: string | null
          id?: string
          line1?: string | null
          line2?: string | null
          name?: string | null
          phone?: string | null
          postal_code?: string | null
          state?: string | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      _record_specialty_claim_attempt: {
        Args: { p_claim_id?: string; p_command: Json; p_result: Json }
        Returns: Json
      }
      _single_store_compat_owner: { Args: never; Returns: string }
      accept_specialty_claim: { Args: { p_command: Json }; Returns: Json }
      accept_tag_candidate: {
        Args: { accepted_label: string; candidate_id: string }
        Returns: Json
      }
      acquire_checkout_dependency_lease: {
        Args: { p_dependency: string; p_lease_seconds: number; p_limit: number }
        Returns: string
      }
      activate_analytics_dataset:
        | { Args: { p_at: string; p_environment: string }; Returns: Json }
        | {
            Args: {
              p_at: string
              p_environment: string
              p_history_mode: string
            }
            Returns: Json
          }
      advance_admin_shipping_group: {
        Args: {
          p_actor_id?: string
          p_primary_order_id: string
          p_status: string
        }
        Returns: Json
      }
      analytics_accept_current_consent: {
        Args: {
          p_consent_version: number
          p_dataset_id: string
          p_prior_receipt_id?: string
        }
        Returns: string
      }
      analytics_append_fact: { Args: { p_fact: Json }; Returns: string }
      analytics_claim_batch: {
        Args: { p_dataset_id: string; p_lease_seconds: number; p_limit: number }
        Returns: Json
      }
      analytics_claim_publications: {
        Args: { p_dataset_id: string; p_lease_seconds: number; p_limit: number }
        Returns: {
          attempt: number
          environment: string
          fact: Json
          lease_expires_at: string
          lease_token: string
          publication_id: string
        }[]
      }
      analytics_claim_purchase_batch: {
        Args: { p_dataset_id: string; p_lease_seconds: number; p_limit: number }
        Returns: Json
      }
      analytics_commerce_query: {
        Args: {
          p_behavior?: Json
          p_dataset_id: string
          p_limit: number
          p_offset: number
          p_operation: string
          p_variables: Json
        }
        Returns: Json
      }
      analytics_complete_publication: {
        Args: { p_dataset_id: string; p_id: string; p_lease_token: string }
        Returns: boolean
      }
      analytics_fact_scalar_schemas: { Args: never; Returns: Json }
      analytics_fail_publication: {
        Args: {
          p_category: string
          p_dataset_id: string
          p_id: string
          p_lease_token: string
          p_retry_after_seconds: number
          p_terminal: boolean
        }
        Returns: boolean
      }
      analytics_has_active_journey_link: {
        Args: { p_dataset_id: string; p_order_id: string; p_session_id: string }
        Returns: boolean
      }
      analytics_native_advance: {
        Args: { p_dataset_id: string; p_last_id: string }
        Returns: boolean
      }
      analytics_native_probe: { Args: { p_dataset_id: string }; Returns: Json }
      analytics_observer_clock: {
        Args: { p_dataset_id: string }
        Returns: string
      }
      analytics_read_history_evidence: {
        Args: { p_dataset_id: string }
        Returns: Json
      }
      analytics_reconciliation_snapshot: {
        Args: {
          p_dataset_id: string
          p_end: string
          p_limit: number
          p_start: string
        }
        Returns: Json
      }
      analytics_reconciliation_source: {
        Args: { p_dataset_id: string; p_end: string; p_start: string }
        Returns: Json
      }
      analytics_record_native_retention: {
        Args: {
          p_dataset_id: string
          p_months: number
          p_retained_from: string
          p_verified_at: string
        }
        Returns: boolean
      }
      analytics_record_operational_outcome: {
        Args: { p_dataset_id: string; p_outcome: Json }
        Returns: undefined
      }
      analytics_refresh_claim: { Args: { p_dataset_id: string }; Returns: Json }
      analytics_refresh_finish: {
        Args: {
          p_dataset_id: string
          p_observed_at: string
          p_result: string
          p_token: string
        }
        Returns: boolean
      }
      analytics_refresh_snapshot: {
        Args: { p_dataset_id: string; p_token: string }
        Returns: Json
      }
      analytics_report_privacy_epoch: {
        Args: { p_dataset_id: string }
        Returns: string
      }
      analytics_revoke_receipt: {
        Args: { p_dataset_id: string; p_receipt_id: string }
        Returns: boolean
      }
      analytics_snapshot_catalog_label: {
        Args: { p_raw: string }
        Returns: string
      }
      analytics_valid_acquisition: {
        Args: { p_dimensions: Json }
        Returns: boolean
      }
      analytics_valid_lines: { Args: { p_lines: Json }; Returns: boolean }
      analytics_valid_payload: {
        Args: { p_kind: string; p_payload: Json }
        Returns: boolean
      }
      apply_checkout_dispute_receipt: {
        Args: { p_dispute: Json; p_event_id: string; p_order_id: string }
        Returns: undefined
      }
      apply_checkout_financial_fact: {
        Args: { p_fact: Json; p_provider_time: string; p_review?: string }
        Returns: Json
      }
      apply_checkout_payment_with_analytics: {
        Args: {
          p_fact: Json
          p_provider_time: string
          p_review?: string
          p_source: Json
        }
        Returns: Json
      }
      apply_inventory_sale_mutation: {
        Args: {
          p_action: string
          p_actor_id: string
          p_draft?: Json
          p_expected_pricing_revision?: string
          p_expected_revision?: number
          p_mutation_id: string
          p_sale_id?: string
        }
        Returns: Json
      }
      attach_admin_shipping_companion: {
        Args: {
          p_actor_id: string
          p_expected_revision: number
          p_order_id: string
          p_primary_order_id: string
        }
        Returns: Json
      }
      attach_square_checkout_order: {
        Args: {
          p_order_id: string
          p_shipping_cents: number
          p_square_order_id: string
          p_square_order_version: number
          p_tax_calculation_id: string
          p_tax_cents: number
          p_total_cents: number
        }
        Returns: boolean
      }
      begin_admin_shipping_label_purchase: {
        Args: {
          p_actor_id: string
          p_expected_revision: number
          p_quote_id: string
          p_rate_id: string
        }
        Returns: Json
      }
      begin_checkout_mail_handoff: {
        Args: { p_id: string; p_token: string }
        Returns: boolean
      }
      begin_checkout_payment_dispatch: {
        Args: {
          p_attempt_id: string
          p_owner_binding: string
          p_request_digest: string
          p_source_digest: string
        }
        Returns: Json
      }
      checkout_financial_admission: {
        Args: { p_kind: string; p_order_id: string; p_shopper_binding: string }
        Returns: number
      }
      claim_checkout_mail: {
        Args: { p_limit: number; p_order_id?: string }
        Returns: Json
      }
      claim_checkout_notifications: { Args: { p_limit: number }; Returns: Json }
      claim_checkout_notifications_for_order: {
        Args: { p_limit: number; p_order_id: string }
        Returns: Json
      }
      claim_checkout_notifications_v2: {
        Args: {
          p_include_reseller?: boolean
          p_limit: number
          p_order_id?: string
        }
        Returns: Json
      }
      claim_checkout_recovery: {
        Args: { p_lease_seconds: number; p_limit: number; p_now: string }
        Returns: Json
      }
      consume_square_checkout_reservation:
        | {
            Args: { p_order_id: string; p_square_payment_id: string }
            Returns: boolean
          }
        | {
            Args: {
              p_order_id: string
              p_paid_at: string
              p_square_payment_id: string
            }
            Returns: boolean
          }
      enqueue_checkout_recovery: {
        Args: {
          p_due_at: string
          p_event_id?: string
          p_kind: string
          p_order_id?: string
          p_reason?: string
          p_unique_key: string
        }
        Returns: undefined
      }
      finalize_admin_shipping_label_purchase: {
        Args: { p_attempt_id: string; p_evidence: Json }
        Returns: Json
      }
      finish_checkout_expiry: {
        Args: { p_canceled_square_order_id?: string; p_order_id: string }
        Returns: string
      }
      finish_checkout_mail: {
        Args: {
          p_id: string
          p_outcome: string
          p_phase?: string
          p_reply?: number
          p_token: string
        }
        Returns: boolean
      }
      finish_checkout_mail_disposition: {
        Args: {
          p_id: string
          p_outcome: string
          p_phase?: string
          p_reply?: number
          p_token: string
        }
        Returns: string
      }
      finish_checkout_notification: {
        Args: { p_notification_id: string; p_succeeded: boolean }
        Returns: boolean
      }
      finish_checkout_recovery: {
        Args: {
          p_id: string
          p_lease_token: string
          p_next_attempt_at?: string
          p_reason?: string
          p_result: string
        }
        Returns: boolean
      }
      get_or_create_checkout_payment_attempt: {
        Args: { p_method: string; p_order_id: string; p_owner_binding: string }
        Returns: Json
      }
      get_store_access_settings: { Args: never; Returns: Json }
      insert_admin_shipping_guest_token: {
        Args: {
          p_expires_at: string
          p_order_id: string
          p_recipient_email: string
          p_token_hash: string
        }
        Returns: boolean
      }
      is_admin: { Args: never; Returns: boolean }
      is_admin_for_tenant: { Args: { target_tenant: string }; Returns: boolean }
      is_dev: { Args: never; Returns: boolean }
      is_super_admin: { Args: never; Returns: boolean }
      list_admin_shipping_candidates: {
        Args: {
          p_actor_id: string
          p_order_id: string
          p_page?: number
          p_query?: string
        }
        Returns: Json
      }
      list_effectively_priced_products: {
        Args: { p_filters: Json }
        Returns: Json
      }
      list_inventory_sales: {
        Args: { p_limit?: number; p_page?: number; p_status?: string }
        Returns: Json
      }
      maintain_checkout_diagnostic_events: { Args: never; Returns: string }
      mark_checkout_expiry: { Args: { p_order_id: string }; Returns: Json }
      oldest_checkout_recovery_due_ms: { Args: never; Returns: number }
      preview_inventory_sale: {
        Args: {
          p_draft: Json
          p_expected_revision?: number
          p_limit?: number
          p_page?: number
          p_sale_id?: string
        }
        Returns: Json
      }
      process_square_dispute_event: {
        Args: {
          p_amount_cents: number
          p_currency: string
          p_dispute_reason: string
          p_dispute_state: string
          p_due_at: string
          p_event_data: Json
          p_event_type: string
          p_location_id: string
          p_merchant_id: string
          p_payload_sha256: string
          p_square_created_at: string
          p_square_dispute_id: string
          p_square_event_id: string
          p_square_payment_id: string
        }
        Returns: Json
      }
      process_square_payment_event: {
        Args: {
          p_amount_cents: number
          p_currency: string
          p_event_data: Json
          p_event_type: string
          p_location_id: string
          p_merchant_id: string
          p_payload_sha256: string
          p_payment_status: string
          p_risk_level: string
          p_square_created_at: string
          p_square_event_id: string
          p_square_order_id: string
          p_square_payment_id: string
        }
        Returns: Json
      }
      process_square_refund_event: {
        Args: {
          p_amount_cents: number
          p_currency: string
          p_event_data: Json
          p_event_type: string
          p_location_id: string
          p_merchant_id: string
          p_payload_sha256: string
          p_refund_status: string
          p_square_created_at: string
          p_square_event_id: string
          p_square_payment_id: string
          p_square_refund_id: string
        }
        Returns: Json
      }
      prune_admin_shipping_diagnostics: {
        Args: { p_limit?: number }
        Returns: Json
      }
      read_admin_shipping_context: {
        Args: { p_actor_id: string; p_order_id: string }
        Returns: Json
      }
      read_admin_shipping_group: {
        Args: { p_actor_id: string; p_order_id: string }
        Returns: Json
      }
      read_admin_shipping_label_attempt: {
        Args: { p_actor_id: string; p_order_id: string }
        Returns: Json
      }
      read_admin_shipping_quote: {
        Args: { p_actor_id: string; p_quote_id: string }
        Returns: Json
      }
      read_checkout_health: { Args: never; Returns: Json }
      read_inventory_discount_sale: {
        Args: { p_sale_id: string }
        Returns: Json
      }
      read_inventory_sale_mutation: {
        Args: { p_actor_id: string; p_mutation_id: string }
        Returns: Json
      }
      read_specialty_claim_result: {
        Args: { p_attempt_id: string; p_recovery_hash: string }
        Returns: Json
      }
      read_specialty_claim_result_with_context: {
        Args: { p_attempt_id: string; p_recovery_hash: string }
        Returns: Json
      }
      receive_checkout_square_event: {
        Args: {
          p_event_id: string
          p_kind: string
          p_payload: Json
          p_payload_hash: string
        }
        Returns: string
      }
      record_admin_shipping_diagnostic: {
        Args: {
          p_actor_id: string
          p_details: Json
          p_order_id: string
          p_stage: string
        }
        Returns: undefined
      }
      record_admin_shipping_label_evidence: {
        Args: { p_attempt_id: string; p_evidence: Json; p_state: string }
        Returns: Json
      }
      record_checkout_diagnostic_event: {
        Args: { p_event: Json }
        Returns: boolean
      }
      record_checkout_payment_outcome: {
        Args: {
          p_attempt_id: string
          p_provider_payment_id?: string
          p_state?: string
          p_verified_facts?: Json
        }
        Returns: Json
      }
      record_checkout_terminal_capture: {
        Args: {
          p_attempt_id: string
          p_fact: Json
          p_method: string
          p_provider_time: string
          p_reference_id: string
          p_square_order_id: string
        }
        Returns: Json
      }
      record_checkout_worker_heartbeat: {
        Args: { p_worker: string }
        Returns: undefined
      }
      record_shippo_tracking_update: {
        Args: {
          p_carrier: string
          p_status: string
          p_tracking_number: string
          p_tracking_url: string
        }
        Returns: Json
      }
      record_square_payment_details: {
        Args: {
          p_amount_cents: number
          p_currency: string
          p_details: Json
          p_payment_status: string
          p_square_order_id: string
          p_square_payment_id: string
        }
        Returns: undefined
      }
      reject_checkout_quote_before_attach: {
        Args: { p_order_id: string; p_owner_binding: string }
        Returns: boolean
      }
      release_checkout_dependency_lease: {
        Args: { p_token: string }
        Returns: undefined
      }
      release_square_checkout_reservation: {
        Args: { p_order_id: string; p_reason: string }
        Returns: boolean
      }
      reserve_checkout_inventory_v2: {
        Args: { p_request: Json }
        Returns: Json
      }
      reserve_checkout_inventory_v2_with_analytics: {
        Args: { p_analytics: Json; p_request: Json }
        Returns: Json
      }
      reserve_checkout_inventory_v3: { Args: { r: Json }; Returns: Json }
      reserve_square_checkout_inventory:
        | {
            Args: {
              p_billing_address: Json
              p_cart_hash: string
              p_currency: string
              p_customer_state: string
              p_expires_at: string
              p_fulfillment: string
              p_guest_email: string
              p_idempotency_key: string
              p_items: Json
              p_payment_method: string
              p_pickup_contact?: Json
              p_protection_evidence: Json
              p_shipping_address: Json
              p_shipping_cents: number
              p_subtotal_cents: number
              p_tax_calculation_id: string
              p_tax_cents: number
              p_tenant_id: string
              p_total_cents: number
              p_user_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_billing_address: Json
              p_cart_hash: string
              p_currency: string
              p_customer_state: string
              p_expires_at: string
              p_fulfillment: string
              p_guest_email: string
              p_idempotency_key: string
              p_items: Json
              p_payment_method: string
              p_pickup_contact?: Json
              p_protection_evidence: Json
              p_shipping_address: Json
              p_shipping_cents: number
              p_subtotal_cents: number
              p_tax_calculation_id: string
              p_tax_cents: number
              p_total_cents: number
              p_user_id: string
            }
            Returns: Json
          }
      reserve_square_checkout_inventory_with_address: {
        Args: {
          p_cart_hash: string
          p_currency: string
          p_customer_state: string
          p_expires_at: string
          p_fulfillment: string
          p_guest_email: string
          p_idempotency_key: string
          p_items: Json
          p_protection_evidence: Json
          p_shipping_address: Json
          p_shipping_cents: number
          p_subtotal_cents: number
          p_tax_calculation_id: string
          p_tax_cents: number
          p_tenant_id: string
          p_total_cents: number
          p_user_id: string
        }
        Returns: Json
      }
      reserve_square_checkout_inventory_with_analytics: {
        Args: { p_analytics: Json; p_checkout: Json }
        Returns: Json
      }
      reserve_square_checkout_inventory_without_billing: {
        Args: {
          p_cart_hash: string
          p_currency: string
          p_customer_state: string
          p_expires_at: string
          p_fulfillment: string
          p_guest_email: string
          p_idempotency_key: string
          p_items: Json
          p_protection_evidence: Json
          p_shipping_address: Json
          p_shipping_cents: number
          p_subtotal_cents: number
          p_tax_calculation_id: string
          p_tax_cents: number
          p_tenant_id: string
          p_total_cents: number
          p_user_id: string
        }
        Returns: Json
      }
      resolve_current_prices: { Args: { p_selection: Json }; Returns: Json }
      resolve_inventory_discount_prices: {
        Args: { p_owner: string; p_product_ids: string[] }
        Returns: Json
      }
      resolve_store_product_offer: {
        Args: { p_product_id: string }
        Returns: Json
      }
      restore_admin_shipping_companion: {
        Args: {
          p_actor_id: string
          p_expected_revision: number
          p_order_id: string
        }
        Returns: Json
      }
      save_admin_shipping_address: {
        Args: {
          p_actor_id: string
          p_address: Json
          p_affected_order_ids: string[]
          p_expected_revision: number
          p_order_id: string
          p_reviewed_context?: Json
        }
        Returns: Json
      }
      save_admin_shipping_quote: {
        Args: {
          p_actor_id: string
          p_context: Json
          p_parcel: Json
          p_rate_ids: string[]
          p_shipment_id: string
        }
        Returns: Json
      }
      save_specialty_product: {
        Args: {
          p_actor_id: string
          p_compatibility_tenant_id: string
          p_input: Json
          p_product_id: string
        }
        Returns: Json
      }
      search_inventory_discount_products: {
        Args: { p_category: string; p_page: number; p_query: string }
        Returns: Json
      }
      set_inventory_sales_enabled: {
        Args: { p_enabled: boolean; p_expected_revision: number }
        Returns: Json
      }
      set_specialty_campaign_enabled: {
        Args: {
          p_actor_id: string
          p_campaign_id: string
          p_enabled: boolean
          p_expected_revision: number
          p_identity_key_fingerprint: string
        }
        Returns: Json
      }
      sweep_checkout_recovery: { Args: { p_limit: number }; Returns: undefined }
      update_specialty_claim_status: {
        Args: {
          p_actor_id: string
          p_claim_id: string
          p_expected_revision: number
          p_status: string
        }
        Returns: Json
      }
      upsert_store_access_settings: {
        Args: {
          p_checkout_lock_enabled: boolean
          p_checkout_lock_message: string
          p_site_lock_enabled: boolean
          p_site_unlock_at: string
        }
        Returns: Json
      }
      write_staff_order_fulfillment: {
        Args: {
          p_action: string
          p_actor_id: string
          p_carrier?: string
          p_order_id: string
          p_tracking_number?: string
        }
        Returns: {
          actual_shipping_cost_cents: number | null
          cart_hash: string | null
          checkout_attempt_guarded: boolean
          checkout_expiry_marked_at: string | null
          checkout_financial_review: string | null
          checkout_guest_context_hash: string | null
          checkout_protection_evidence: Json
          created_at: string | null
          currency: string | null
          customer_state: string | null
          expires_at: string | null
          failure_reason: string | null
          fulfillment: string | null
          fulfillment_status: string | null
          guest_email: string | null
          id: string
          idempotency_key: string | null
          label_created_at: string | null
          label_created_by: string | null
          label_url: string | null
          payment_transaction_id: string | null
          pickup_instructions: string | null
          pickup_location_id: string | null
          pickup_name: string | null
          pickup_phone: string | null
          refund_amount: number | null
          refunded_at: string | null
          shipped_at: string | null
          shipping: number
          shipping_carrier: string | null
          shipping_group_order_count: number
          shipping_revision: number
          ships_with_order_id: string | null
          square_order_id: string | null
          square_order_version: number | null
          status: string | null
          subtotal: number
          tax_amount: number | null
          tax_calculation_id: string | null
          tenant_id: string | null
          total: number
          tracking_number: string | null
          tracking_url: string | null
          updated_at: string | null
          user_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "orders"
          isOneToOne: false
          isSetofReturn: true
        }
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const

