-- +goose Up
-- 统一生产印花编号为六位纯数字，并从 100001 起按组织内发号时间顺序重排历史数据。
LOCK TABLE app.print_codes, app.print_sequences IN ACCESS EXCLUSIVE MODE;

-- 先写入一组不会与目标编号冲突的临时数字，避免唯一约束在批量更新中产生中间冲突。
WITH ranked AS (
    SELECT id,
           row_number() OVER (PARTITION BY org_id ORDER BY issued_at, created_at, id) AS rn
    FROM app.print_codes
)
UPDATE app.print_codes AS pc
SET code = '900000000000000000000000000000000000' || ranked.rn::text
FROM ranked
WHERE pc.id = ranked.id;

WITH ranked AS (
    SELECT id,
           100000 + row_number() OVER (PARTITION BY org_id ORDER BY issued_at, created_at, id) AS code_value
    FROM app.print_codes
)
UPDATE app.print_codes AS pc
SET code = ranked.code_value::text
FROM ranked
WHERE pc.id = ranked.id;

INSERT INTO app.print_sequences(id, org_id, series_key, next_value, min_width, enabled)
SELECT gen_random_uuid(), org.id, 'default', 100001, 6, true
FROM app.organizations AS org
ON CONFLICT (org_id, series_key) DO NOTHING;

UPDATE app.print_sequences AS ps
SET next_value = 100001 + counts.total,
    min_width = 6,
    enabled = true,
    updated_at = clock_timestamp(),
    row_version = ps.row_version + 1
FROM (
    SELECT org_id, count(*)::numeric AS total
    FROM app.print_codes
    GROUP BY org_id
) AS counts
WHERE ps.org_id = counts.org_id AND ps.series_key = 'default';

-- 没有印花记录的组织仍从 100001 开始。
UPDATE app.print_sequences
SET next_value = GREATEST(next_value, 100001),
    min_width = GREATEST(min_width, 6),
    enabled = true,
    updated_at = clock_timestamp(),
    row_version = row_version + 1
WHERE series_key = 'default';

-- +goose Down
-- 编号迁移不可逆，避免回滚后产生重复或不符合新规则的编号。
SELECT 1;
