-- +goose Up
-- 第 14 节的并发约束和查询索引。
CREATE UNIQUE INDEX uq_attempt_running
    ON app.step_attempts (org_id, step_id) WHERE state = 'running';
CREATE UNIQUE INDEX uq_export_building
    ON app.archive_exports (org_id, book_id) WHERE state = 'building';
CREATE UNIQUE INDEX uq_publication_inflight
    ON app.publication_attempts (org_id, publication_id)
    WHERE state IN ('queued', 'submitting', 'accepted', 'reviewing', 'uncertain');
CREATE INDEX ix_local_ready
    ON app.steps (org_id, priority DESC, run_after, id)
    WHERE executor = 'local' AND state = 'queued';
CREATE INDEX ix_attempt_lease
    ON app.step_attempts (org_id, lease_until, id)
    WHERE state = 'running' AND lease_until IS NOT NULL;
CREATE INDEX ix_outbox_pending
    ON app.outbox_events (org_id, available_at, id) WHERE sent_at IS NULL;
CREATE INDEX ix_publication_shop
    ON app.publications (org_id, shop_id, created_at DESC, id DESC);
CREATE INDEX ix_publication_batch_state
    ON app.publications (org_id, batch_id, state, id);
CREATE INDEX ix_source_pool ON app.source_items (org_id, channel, captured_at DESC, id DESC);
CREATE INDEX ix_design_review ON app.design_versions (org_id, state, created_at, id);
CREATE INDEX ix_asset_content ON app.assets (org_id, sha256, size_bytes) WHERE state = 'ready';
CREATE INDEX ix_archive_code ON app.archive_entries (org_id, print_code_id, book_id);
CREATE INDEX ix_sku_products ON app.product_skus (org_id, production_sku_id, product_id);
CREATE INDEX ix_product_shops ON app.publications (org_id, product_id, shop_id);
CREATE INDEX ix_step_dependents ON app.step_dependencies (org_id, requires_step_id, step_id);
CREATE INDEX ix_external_task ON app.external_calls (org_id, integration_id, provider_task_id);
CREATE INDEX ix_audit_entity ON app.audit_events (org_id, entity_type, entity_id, occurred_at DESC);

-- 仅在本次迁移创建的组织表上应用策略。无组织上下文时读不到行，写入也会失败。
-- +goose StatementBegin
DO $$
DECLARE
    tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'members', 'devices', 'sessions',
        'integrations', 'shops', 'device_shops', 'assets',
        'batches', 'steps', 'step_dependencies', 'step_attempts', 'outbox_events',
        'collection_rules', 'source_items', 'source_images', 'designs', 'design_versions', 'design_faces', 'generation_jobs', 'generation_results',
        'inspection_policies', 'risk_terms', 'inspections', 'reviews', 'print_sequences', 'print_codes',
        'archive_books', 'archive_exports', 'archive_entries',
        'styles', 'style_versions', 'variants', 'template_sets', 'template_versions', 'template_slots', 'title_rules', 'products', 'product_images', 'production_skus', 'product_skus',
        'external_calls', 'usage_events', 'publications', 'publication_attempts', 'publication_receipts',
        'audit_events', 'legacy_mappings'
    ] LOOP
        EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format($policy$
            CREATE POLICY org_scope ON app.%I
            USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
            WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
        $policy$, tbl);
    END LOOP;
END $$;
-- +goose StatementEnd

-- 独立部署由初始化脚本创建角色。开发库若未创建运行角色，不向其他身份放宽权限。
-- +goose StatementBegin
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_api')
       AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_worker') THEN
        RETURN;
    END IF;

    GRANT USAGE ON SCHEMA app TO tapams_api, tapams_worker;
    GRANT SELECT ON
        app.organizations, app.users, app.members, app.devices,
        app.sessions, app.integrations, app.shops, app.device_shops,
        app.assets, app.batches, app.steps, app.step_dependencies,
        app.step_attempts, app.outbox_events, app.collection_rules, app.source_items,
        app.source_images, app.designs, app.design_versions, app.design_faces,
        app.generation_jobs, app.generation_results, app.inspection_policies, app.risk_terms,
        app.inspections, app.reviews, app.print_sequences, app.print_codes,
        app.archive_books, app.archive_exports, app.archive_entries, app.styles,
        app.style_versions, app.variants, app.template_sets, app.template_versions,
        app.template_slots, app.title_rules, app.products, app.product_images,
        app.production_skus, app.product_skus, app.external_calls, app.usage_events,
        app.publications, app.publication_attempts, app.publication_receipts, app.audit_events,
        app.legacy_mappings
        TO tapams_api;
    GRANT SELECT ON
        app.members, app.devices, app.integrations, app.shops,
        app.device_shops, app.assets, app.batches, app.steps,
        app.step_dependencies, app.step_attempts, app.outbox_events, app.collection_rules,
        app.source_items, app.source_images, app.designs, app.design_versions,
        app.design_faces, app.generation_jobs, app.generation_results, app.inspection_policies,
        app.risk_terms, app.inspections, app.reviews, app.print_sequences,
        app.print_codes, app.archive_books, app.archive_exports, app.archive_entries,
        app.styles, app.style_versions, app.variants, app.template_sets,
        app.template_versions, app.template_slots, app.title_rules, app.products,
        app.product_images, app.production_skus, app.product_skus, app.external_calls,
        app.usage_events, app.publications, app.publication_attempts, app.publication_receipts
        TO tapams_worker;

    GRANT INSERT ON
        app.members, app.devices, app.sessions, app.integrations,
        app.shops, app.device_shops, app.collection_rules, app.inspection_policies,
        app.risk_terms, app.reviews, app.print_sequences, app.print_codes,
        app.archive_books, app.styles, app.style_versions, app.variants,
        app.template_sets, app.template_versions, app.template_slots, app.title_rules
        TO tapams_api;
    GRANT INSERT ON
        app.assets, app.batches, app.steps, app.step_dependencies,
        app.step_attempts, app.outbox_events, app.source_items, app.source_images,
        app.designs, app.design_versions, app.design_faces, app.generation_jobs,
        app.generation_results, app.inspections, app.archive_exports, app.archive_entries,
        app.products, app.product_images, app.production_skus, app.product_skus,
        app.external_calls, app.usage_events, app.publications, app.publication_attempts,
        app.publication_receipts, app.audit_events
        TO tapams_api, tapams_worker;

    -- 不授予全表更新、删除或截断。审核、用量、回执和审计等记录只追加。
    GRANT UPDATE (role, state, updated_at, row_version)
        ON app.members TO tapams_api;
    GRANT UPDATE (label, client_version, capabilities, last_seen_at, state, updated_at, row_version)
        ON app.devices TO tapams_api;
    GRANT UPDATE (refresh_digest, expires_at, revoked_at, updated_at, row_version)
        ON app.sessions TO tapams_api;
    GRANT UPDATE (credential_ref, state, expires_at, last_checked_at, updated_at, row_version)
        ON app.integrations TO tapams_api;
    GRANT UPDATE (name, auth_state, auth_expires_at, last_synced_at, removed_at, removed_by, updated_at, row_version)
        ON app.shops TO tapams_api;
    GRANT UPDATE (binding_key, enabled, verified_at, updated_at, row_version)
        ON app.device_shops TO tapams_api;
    GRANT UPDATE (sha256, mime_type, size_bytes, width_px, height_px, dpi_x, dpi_y, has_alpha, state, verified_at, updated_at, row_version)
        ON app.assets TO tapams_api, tapams_worker;
    GRANT UPDATE (state, finished_at, updated_at, row_version)
        ON app.batches TO tapams_api, tapams_worker;
    GRANT UPDATE (state, priority, run_after, generation, result, last_error, bound_device_id, updated_at, row_version)
        ON app.steps TO tapams_api, tapams_worker;
    GRANT UPDATE (lease_until, heartbeat_at, state, ended_at, result_hash, error_code, updated_at, row_version)
        ON app.step_attempts TO tapams_api, tapams_worker;
    GRANT UPDATE (available_at, locked_until, claim_key, send_count, sent_at, last_error, updated_at, row_version)
        ON app.outbox_events TO tapams_api, tapams_worker;
    GRANT UPDATE (platform, market, integration_id, schedule, timezone, filters, next_run_at, enabled, updated_at, row_version)
        ON app.collection_rules TO tapams_api;
    GRANT UPDATE (label, archived_at, updated_at, row_version)
        ON app.designs TO tapams_api, tapams_worker;
    GRANT UPDATE (state, frozen_at, updated_at, row_version)
        ON app.design_versions TO tapams_api, tapams_worker;
    GRANT UPDATE (art_asset_id, reference_image_id, placement, quality, updated_at, row_version)
        ON app.design_faces TO tapams_api, tapams_worker;
    GRANT UPDATE (state, updated_at, row_version)
        ON app.generation_jobs TO tapams_api, tapams_worker;
    GRANT UPDATE (state, reason, updated_at, row_version)
        ON app.generation_results TO tapams_api, tapams_worker;
    GRANT UPDATE (state, evidence, finished_at, updated_at, row_version)
        ON app.inspections TO tapams_api, tapams_worker;
    GRANT UPDATE (next_value, min_width, enabled, updated_at, row_version)
        ON app.print_sequences TO tapams_api;
    GRANT UPDATE (retired_at, updated_at, row_version)
        ON app.print_codes TO tapams_api;
    GRANT UPDATE (next_position, published_revision, state, updated_at, row_version)
        ON app.archive_books TO tapams_api;
    GRANT UPDATE (asset_id, state, finished_at, error_code, updated_at, row_version)
        ON app.archive_exports TO tapams_api, tapams_worker;
    GRANT UPDATE (state, written_revision, updated_at, row_version)
        ON app.archive_entries TO tapams_api, tapams_worker;
    GRANT UPDATE (name, archived_at, updated_at, row_version)
        ON app.styles TO tapams_api;
    GRANT UPDATE (platform, site, category_id, price, currency, weight_g, logistics, attributes, schema_version, frozen_at, updated_at, row_version)
        ON app.style_versions TO tapams_api;
    GRANT UPDATE (color_label, size_label, archived_at, updated_at, row_version)
        ON app.variants TO tapams_api;
    GRANT UPDATE (name, archived_at, updated_at, row_version)
        ON app.template_sets TO tapams_api;
    GRANT UPDATE (layout_schema, frozen_at, updated_at, row_version)
        ON app.template_versions TO tapams_api;
    GRANT UPDATE (kind, color_code, sort_no, base_asset_id, regions, updated_at, row_version)
        ON app.template_slots TO tapams_api;
    GRANT UPDATE (title_th, state, frozen_at, updated_at, row_version)
        ON app.products TO tapams_api, tapams_worker;
    GRANT UPDATE (transform, asset_id, validation, sort_no, updated_at, row_version)
        ON app.product_images TO tapams_api, tapams_worker;
    GRANT UPDATE (retired_at, updated_at, row_version)
        ON app.production_skus TO tapams_api, tapams_worker;
    GRANT UPDATE (price, currency, sort_no, updated_at, row_version)
        ON app.product_skus TO tapams_api, tapams_worker;
    GRANT UPDATE (provider_task_id, state, sent_at, ended_at, response_summary, updated_at, row_version)
        ON app.external_calls TO tapams_api, tapams_worker;
    GRANT UPDATE (state, platform_item_id, last_observed_at, updated_at, row_version)
        ON app.publications TO tapams_api, tapams_worker;
    GRANT UPDATE (state, finished_at, updated_at, row_version)
        ON app.publication_attempts TO tapams_api, tapams_worker;
    GRANT UPDATE (next_run_at, updated_at, row_version) ON app.collection_rules TO tapams_worker;
    GRANT UPDATE (name, auth_state, auth_expires_at, last_synced_at, updated_at, row_version)
        ON app.shops TO tapams_worker;
    GRANT UPDATE (published_revision, updated_at, row_version) ON app.archive_books TO tapams_worker;
END $$;
-- +goose StatementEnd

-- 父版本冻结后禁止通过子表绕过冻结；权限不允许重挂父键或直接删除。
-- +goose StatementBegin
CREATE FUNCTION app.guard_frozen_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    is_locked boolean;
BEGIN
    IF TG_TABLE_NAME IN ('products', 'design_versions', 'style_versions', 'template_versions') THEN
        IF OLD.frozen_at IS NOT NULL AND
           (to_jsonb(OLD) - ARRAY['state','updated_at','row_version']) IS DISTINCT FROM
           (to_jsonb(NEW) - ARRAY['state','updated_at','row_version']) THEN
            RAISE EXCEPTION '不允许修改已冻结版本' USING ERRCODE = '23514';
        END IF;
        IF TG_TABLE_NAME = 'design_versions' THEN
            IF NEW.state IN ('ready','in_review','approved') AND OLD.state = 'draft' THEN
                IF (SELECT count(*) FROM app.design_faces
                    WHERE org_id = NEW.org_id AND design_version_id = NEW.id
                      AND (NEW.face_mode = 'pair' OR side = NEW.face_mode))
                    <> (CASE WHEN NEW.face_mode = 'pair' THEN 2 ELSE 1 END) THEN
                    RAISE EXCEPTION '印面不完整' USING ERRCODE = '23514';
                END IF;
                NEW.frozen_at := coalesce(NEW.frozen_at, now());
            END IF;
        ELSIF TG_TABLE_NAME = 'products' THEN
            IF NEW.state = 'frozen' THEN
                NEW.frozen_at := coalesce(NEW.frozen_at, now());
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'design_faces' THEN
        SELECT frozen_at IS NOT NULL OR state <> 'draft' OR face_mode NOT IN ('pair', NEW.side)
          INTO is_locked FROM app.design_versions
          WHERE org_id = NEW.org_id AND id = NEW.design_version_id FOR UPDATE;
    ELSIF TG_TABLE_NAME = 'template_slots' THEN
        SELECT frozen_at IS NOT NULL INTO is_locked FROM app.template_versions
          WHERE org_id = NEW.org_id AND id = NEW.template_version_id FOR UPDATE;
    ELSE
        SELECT frozen_at IS NOT NULL OR state IN ('frozen','retired') INTO is_locked FROM app.products
          WHERE org_id = NEW.org_id AND id = NEW.product_id FOR UPDATE;
    END IF;
    IF is_locked THEN
        RAISE EXCEPTION '子项与版本不匹配或版本已冻结' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER guard_version BEFORE UPDATE ON app.products
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();
CREATE TRIGGER guard_version BEFORE UPDATE ON app.design_versions
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();
CREATE TRIGGER guard_version BEFORE UPDATE ON app.style_versions
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();
CREATE TRIGGER guard_version BEFORE UPDATE ON app.template_versions
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();
CREATE TRIGGER guard_version BEFORE INSERT OR UPDATE ON app.design_faces
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();
CREATE TRIGGER guard_version BEFORE INSERT OR UPDATE ON app.template_slots
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();
CREATE TRIGGER guard_version BEFORE INSERT OR UPDATE ON app.product_images
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();
CREATE TRIGGER guard_version BEFORE INSERT OR UPDATE ON app.product_skus
    FOR EACH ROW EXECUTE FUNCTION app.guard_frozen_version();

-- 发号必须绑定同版本的通过记录，拒绝用驳回记录占号。
-- +goose StatementBegin
CREATE FUNCTION app.guard_print_code() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM app.reviews WHERE org_id = NEW.org_id AND id = NEW.review_id
          AND design_version_id = NEW.design_version_id AND decision = 'approve'
    ) THEN
        RAISE EXCEPTION '该印花版本没有对应的通过记录' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER guard_approval BEFORE INSERT ON app.print_codes
    FOR EACH ROW EXECUTE FUNCTION app.guard_print_code();

-- +goose Down
-- 不在带数据的环境撤销隔离。检查和撤销同处一个事务，失败自动恢复策略。
-- +goose StatementBegin
DO $$
DECLARE
    tbl text;
    populated boolean;
BEGIN
    FOR tbl IN SELECT tablename FROM pg_policies
               WHERE schemaname = 'app' AND policyname = 'org_scope'
    LOOP
        EXECUTE format('ALTER TABLE app.%I NO FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format('SELECT EXISTS (SELECT FROM app.%I)', tbl) INTO populated;
        IF populated THEN
            RAISE EXCEPTION '业务表已有数据，拒绝撤销组织隔离';
        END IF;
        EXECUTE format('DROP POLICY org_scope ON app.%I', tbl);
        EXECUTE format('ALTER TABLE app.%I DISABLE ROW LEVEL SECURITY', tbl);
    END LOOP;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'tapams_api') THEN
        REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA app FROM tapams_api, tapams_worker;
    END IF;
END $$;
-- +goose StatementEnd
DROP TRIGGER guard_approval ON app.print_codes;
DROP FUNCTION app.guard_print_code();
DROP TRIGGER guard_version ON app.products;
DROP TRIGGER guard_version ON app.design_versions;
DROP TRIGGER guard_version ON app.style_versions;
DROP TRIGGER guard_version ON app.template_versions;
DROP TRIGGER guard_version ON app.design_faces;
DROP TRIGGER guard_version ON app.template_slots;
DROP TRIGGER guard_version ON app.product_images;
DROP TRIGGER guard_version ON app.product_skus;
DROP FUNCTION app.guard_frozen_version();
DROP INDEX app.uq_attempt_running;
DROP INDEX app.uq_export_building;
DROP INDEX app.uq_publication_inflight;
DROP INDEX app.ix_local_ready;
DROP INDEX app.ix_attempt_lease;
DROP INDEX app.ix_outbox_pending;
DROP INDEX app.ix_publication_shop;
DROP INDEX app.ix_publication_batch_state;
DROP INDEX app.ix_source_pool;
DROP INDEX app.ix_design_review;
DROP INDEX app.ix_asset_content;
DROP INDEX app.ix_archive_code;
DROP INDEX app.ix_sku_products;
DROP INDEX app.ix_product_shops;
DROP INDEX app.ix_step_dependents;
DROP INDEX app.ix_external_task;
DROP INDEX app.ix_audit_entity;
