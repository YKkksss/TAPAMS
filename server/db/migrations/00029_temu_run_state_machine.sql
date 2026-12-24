-- +goose Up
ALTER TABLE app.temu_collection_runs DROP CONSTRAINT temu_collection_runs_state_check;
ALTER TABLE app.temu_collection_runs ADD CONSTRAINT temu_collection_runs_state_check CHECK (state IN ('queued','page_ready','submitted_to_plugin','plugin_acknowledged','waiting_collection_box','collection_box_matched','fetching_detail','downloading_images','succeeded','partial_failed','failed','paused','collection_box_timeout','detail_failed','image_failed','cancelled'));

-- +goose Down
ALTER TABLE app.temu_collection_runs DROP CONSTRAINT temu_collection_runs_state_check;
ALTER TABLE app.temu_collection_runs ADD CONSTRAINT temu_collection_runs_state_check CHECK (state IN ('queued','running','succeeded','partial_failed','failed','paused','cancelled'));
