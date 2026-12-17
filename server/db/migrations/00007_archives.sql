-- +goose Up
-- Excel 归档。

CREATE TABLE app.archive_books (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    book_key text NOT NULL CHECK (btrim(book_key) <> ''),
    template_asset_id uuid NOT NULL,
    layout_version int NOT NULL CHECK (layout_version > 0),
    layout jsonb NOT NULL,
    next_position bigint NOT NULL DEFAULT 1,
    published_revision bigint NOT NULL DEFAULT 0,
    state text NOT NULL CHECK (state IN ('active', 'archived')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, book_key),
    FOREIGN KEY (org_id, template_asset_id) REFERENCES app.assets (org_id, id) ON DELETE RESTRICT,
    CHECK (next_position >= 1),
    CHECK (published_revision >= 0)
);
COMMENT ON TABLE app.archive_books IS '归档工作簿';

CREATE TABLE app.archive_exports (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    book_id uuid NOT NULL,
    revision bigint NOT NULL,
    through_position bigint NOT NULL,
    step_id uuid NOT NULL,
    asset_id uuid,
    state text NOT NULL CHECK (state IN ('building', 'ready', 'failed')),
    finished_at timestamptz,
    error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, book_id, revision),
    UNIQUE (org_id, step_id),
    FOREIGN KEY (org_id, book_id) REFERENCES app.archive_books (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, step_id) REFERENCES app.steps (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, asset_id) REFERENCES app.assets (org_id, id) ON DELETE RESTRICT,
    CHECK (revision > 0 AND through_position >= 0),
    CHECK (state <> 'ready' OR asset_id IS NOT NULL)
);
COMMENT ON TABLE app.archive_exports IS '导出版本';

CREATE TABLE app.archive_entries (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
    book_id uuid NOT NULL,
    print_code_id uuid NOT NULL,
    position_no bigint NOT NULL,
    sheet_name text NOT NULL CHECK (btrim(sheet_name) <> ''),
    slot_key text NOT NULL CHECK (btrim(slot_key) <> ''),
    global_item_id text,
    placement_note text,
    image_map jsonb NOT NULL,
    state text NOT NULL CHECK (state IN ('reserved', 'written', 'failed')),
    written_revision bigint,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    row_version bigint NOT NULL DEFAULT 1 CHECK (row_version > 0),
    UNIQUE (org_id, id),
    UNIQUE (org_id, book_id, print_code_id),
    UNIQUE (org_id, book_id, position_no),
    UNIQUE (org_id, book_id, sheet_name, slot_key),
    FOREIGN KEY (org_id, book_id, written_revision) REFERENCES app.archive_exports (org_id, book_id, revision) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, book_id) REFERENCES app.archive_books (org_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (org_id, print_code_id) REFERENCES app.print_codes (org_id, id) ON DELETE RESTRICT,
    CHECK (position_no >= 1),
    CHECK ((state = 'written') = (written_revision IS NOT NULL))
);
COMMENT ON TABLE app.archive_entries IS '格位预留';

-- +goose Down
-- 只允许回退空表，已有业务数据时必须通过前向迁移修复。
LOCK TABLE app.archive_books, app.archive_exports, app.archive_entries IN ACCESS EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT FROM app.archive_books)
       OR EXISTS (SELECT FROM app.archive_exports)
       OR EXISTS (SELECT FROM app.archive_entries) THEN
        RAISE EXCEPTION '该组业务表已有数据，拒绝删表回滚';
    END IF;
END $$;
-- +goose StatementEnd
DROP TABLE app.archive_entries RESTRICT;
DROP TABLE app.archive_exports RESTRICT;
DROP TABLE app.archive_books RESTRICT;
