CREATE TABLE event_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  state TEXT NOT NULL
);
CREATE TABLE votes (
  session TEXT NOT NULL,
  round INTEGER NOT NULL,
  voter TEXT NOT NULL,
  choice INTEGER NOT NULL CHECK (choice BETWEEN 0 AND 2),
  PRIMARY KEY (session, round, voter)
);
