-- name: SourceBatch :exec
INSERT INTO app.batches(id,org_id,kind,request_key,request_hash,created_by,selection,state,finished_at)
VALUES ($1,$2,'upload',$3,$4,$5,'{"channel":"upload"}','succeeded',now())
ON CONFLICT (org_id,request_key) DO NOTHING;

-- name: InsertSource :execrows
INSERT INTO app.source_items(id,org_id,channel,source_key,batch_id,route,captured_at,metadata,category)
SELECT sqlc.arg(id), b.org_id,'upload',sqlc.arg(source_key),b.id,sqlc.arg(route),clock_timestamp(),sqlc.arg(metadata),sqlc.arg(category)
FROM app.batches b WHERE b.org_id=sqlc.arg(org_id) AND b.request_key=sqlc.arg(request_key)
ON CONFLICT (org_id,source_key) DO NOTHING;

-- name: InsertSourceImage :exec
INSERT INTO app.source_images(id,org_id,source_id,asset_id,role,sort_no)
VALUES ($1,$2,$3,$4,'reference',0);

-- name: FindSources :many
SELECT s.id,s.batch_id,s.captured_at,s.category,s.revision,s.metadata,s.channel,
       a.id AS asset_id,a.sha256,a.width_px,a.height_px,a.size_bytes,
       COALESCE(u.display_name,'')::text AS uploaded_by,
       COALESCE((SELECT editor.display_name FROM app.audit_events ev
         JOIN app.members em ON em.org_id=ev.org_id AND em.id=ev.actor_id
         JOIN app.users editor ON editor.id=em.user_id
         WHERE ev.org_id=s.org_id AND ev.entity_type='source' AND ev.entity_id=s.id AND ev.action='source.correct'
         ORDER BY ev.occurred_at DESC,ev.id DESC LIMIT 1),'')::text AS corrected_by,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'route',i.route,'count',i.copies,
         'confirmed_by',confirmer.display_name,
         'side',CASE WHEN s.id=i.secondary_id THEN 'back' WHEN i.face_mode='pair' THEN 'front' ELSE i.face_mode END,
         'partner_id',CASE WHEN s.id=i.secondary_id THEN i.primary_id ELSE i.secondary_id END)
         ORDER BY i.created_at DESC) FROM app.source_intents i
         JOIN app.members cm ON cm.org_id=i.org_id AND cm.id=i.created_by
         JOIN app.users confirmer ON confirmer.id=cm.user_id WHERE i.org_id=s.org_id
         AND (s.id=i.primary_id OR s.id=i.secondary_id)), '[]'::jsonb)::jsonb AS intents
FROM app.source_items s
JOIN app.batches b ON b.org_id=s.org_id AND b.id=s.batch_id
LEFT JOIN app.members m ON m.org_id=b.org_id AND m.id=b.created_by
LEFT JOIN app.users u ON u.id=m.user_id
JOIN app.source_images p ON p.org_id=s.org_id AND p.source_id=s.id AND p.sort_no=0
JOIN app.assets a ON a.org_id=p.org_id AND a.id=p.asset_id
WHERE s.org_id=sqlc.arg(org_id) AND s.channel='upload' AND a.state='ready'
 AND (sqlc.narg(source_id)::uuid IS NULL OR s.id=sqlc.narg(source_id))
 AND (sqlc.arg(source_key)::text='' OR s.source_key=sqlc.arg(source_key))
 AND (sqlc.arg(category)::text='' OR s.category=sqlc.arg(category))
 AND (sqlc.narg(batch_id)::uuid IS NULL OR s.batch_id=sqlc.narg(batch_id))
 AND (sqlc.narg(day_start)::timestamptz IS NULL OR (s.captured_at>=sqlc.narg(day_start) AND s.captured_at<sqlc.narg(day_end)::timestamptz))
 AND (sqlc.narg(before_at)::timestamptz IS NULL OR (s.captured_at,s.id)<(sqlc.narg(before_at),sqlc.narg(before_id)::uuid))
ORDER BY s.captured_at DESC,s.id DESC LIMIT sqlc.arg(page_size);

-- name: LockSources :many
SELECT id,category,revision FROM app.source_items
WHERE org_id=$1 AND id=ANY(sqlc.arg(ids)::uuid[]) AND channel='upload'
ORDER BY id FOR UPDATE;

-- name: CorrectSource :exec
UPDATE app.source_items SET category=$3,route=$4,revision=revision+1
WHERE org_id=$1 AND id=$2;

-- name: RecordIntent :execrows
INSERT INTO app.source_intents(id,org_id,primary_id,secondary_id,face_mode,route,copies,created_by)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
ON CONFLICT DO NOTHING;
