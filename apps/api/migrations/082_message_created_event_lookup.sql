CREATE INDEX CONCURRENTLY IF NOT EXISTS message_created_event_lookup_idx
  ON messages.events (conversation_id, ((payload_json->'message'->>'id')), cursor DESC)
  WHERE type='chat.message.created';
