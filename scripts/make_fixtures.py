"""Generates encrypted Rekordbox-style test libraries for the test suite.

Uses the real (empty) Rekordbox 6 schema from pyrekordbox's test data (MIT,
(c) Dylan Jones), fills it with synthetic tracks, and encrypts it with real
SQLCipher 4 using the Rekordbox passphrase, so tests exercise the exact on-disk
format. Also produces a WAL variant that has uncheckpointed changes.

Requires: pip install sqlcipher3-binary
Usage: python3 scripts/make_fixtures.py <path to pyrekordbox master_unlocked.db>
"""
import base64, os, random, re, shutil, sqlite3, sys, zlib

import sqlcipher3

OUT = os.path.join(os.path.dirname(__file__), "..", "packages", "core", "test", "fixtures")
BLOB = b"PN_Pq^*N>(JYe*u^8;Yg76HuZ<mR13S?=>)b9;DpoTXV(6ItkU`}8*m6tx_I{Solh_N#dfe{v="
XOR = b"657f48f84c437cc1"
data = base64.b85decode(BLOB)
KEY = zlib.decompress(bytes(b ^ XOR[i % len(XOR)] for i, b in enumerate(data))).decode()

KEYS = ["Am", "Em", "Bm", "F#m", "Dbm", "Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm",
        "C", "G", "D", "A", "E", "B", "F#", "Db", "Ab", "Eb", "Bb", "F"]
GENRES = ["House", "Tech House", "Techno", "Disco", "Drum & Bass", "Afro House", "Garage"]
ARTISTS = ["Bicep", "Peggy Gou", "Fred again..", "Honey Dijon", "Kerri Chandler", "Bonobo",
           "Jayda G", "Floating Points", "Dixon", "Ross From Friends", "Café del Mar", "DJ Koze"]
WORDS = ["Night", "Glue", "Starry", "Baby", "Shine", "Ocean", "Drift", "Pulse", "Mirage",
         "Velvet", "Sunrise", "Echo", "Neon", "Groove", "Heat", "Fever"]


class Cursor:
    """Adds the NOT NULL created_at/updated_at columns to every INSERT."""

    def __init__(self, cur):
        self.cur = cur

    def execute(self, sql, params=()):
        m = re.match(r"INSERT INTO (\w+) \((.*?)\) VALUES \((.*)\)$", sql, re.S)
        if m:
            sql = f"INSERT INTO {m.group(1)} ({m.group(2)}, created_at, updated_at) VALUES ({m.group(3)}, '2024-01-01 00:00:00.000 +00:00', '2024-01-01 00:00:00.000 +00:00')"
        return self.cur.execute(sql, params)


def build_plain(src, dst, n_tracks):
    shutil.copy(src, dst)
    db = sqlite3.connect(dst)
    rnd = random.Random(42)
    c = Cursor(db.cursor())
    for t in ["djmdContent", "djmdArtist", "djmdGenre", "djmdKey", "djmdSongPlaylist", "djmdPlaylist",
              "djmdCue", "djmdHistory", "djmdSongHistory", "djmdMyTag", "djmdSongMyTag", "djmdAlbum", "djmdLabel"]:
        c.execute(f"DELETE FROM {t}")
    for i, k in enumerate(KEYS, 1):
        c.execute("INSERT INTO djmdKey (ID, ScaleName, Seq, UUID) VALUES (?,?,?,?)", (str(i), k, i, f"k{i}"))
    for i, g in enumerate(GENRES, 1):
        c.execute("INSERT INTO djmdGenre (ID, Name, UUID) VALUES (?,?,?)", (str(i), g, f"g{i}"))
    for i, a in enumerate(ARTISTS, 1):
        c.execute("INSERT INTO djmdArtist (ID, Name, UUID) VALUES (?,?,?)", (str(i), a, f"a{i}"))
    c.execute("INSERT INTO djmdLabel (ID, Name, UUID) VALUES ('1','Ninja Tune','l1')")
    for i, name in enumerate(["Peak time", "Warm up", "Vocal"], 1):
        c.execute("INSERT INTO djmdMyTag (ID, Seq, Name, Attribute, ParentID, UUID) VALUES (?,?,?,?,?,?)",
                  (str(i), i, name, 0, "root", f"mt{i}"))
    for i in range(1, n_tracks + 1):
        title = f"{rnd.choice(WORDS)} {rnd.choice(WORDS)}"
        if i == 1:
            title = "Glue"
        artist = 1 if i == 1 else rnd.randint(1, len(ARTISTS))
        bpm = 12200 if i == 1 else rnd.choice([rnd.randint(11800, 13000), rnd.randint(16800, 17600)])
        key = 1 if i == 1 else rnd.randint(1, len(KEYS))
        c.execute(
            "INSERT INTO djmdContent (ID, Title, ArtistID, GenreID, KeyID, BPM, Length, Rating, ColorID, DJPlayCount,"
            " FolderPath, FileType, BitRate, StockDate, ReleaseYear, LabelID, Analysed, AnalysisDataPath, Commnt, UUID, rb_local_deleted)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (str(i), title, str(artist), str(rnd.randint(1, len(GENRES))), str(key), bpm, rnd.randint(180, 480),
             rnd.randint(0, 5), str(rnd.randint(0, 8)), rnd.randint(0, 30), f"/Users/dj/Music/{i:05d}.mp3", 1, 320,
             f"2024-{rnd.randint(1,12):02d}-{rnd.randint(1,28):02d}", rnd.randint(1995, 2024),
             "1" if i % 10 == 0 else "0", 0 if i % 50 == 0 else 105,
             f"/PIONEER/USBANLZ/{i:03d}/x/ANLZ0000.DAT", "great opener" if i == 1 else "", f"c{i}", 0))
    # A deleted track that must not show up
    c.execute("UPDATE djmdContent SET rb_local_deleted=1, Title='Deleted Ghost' WHERE ID=?", (str(n_tracks),))
    # Duplicate of track 1
    c.execute("UPDATE djmdContent SET Title='Glue', ArtistID='1' WHERE ID='2'")
    # Playlists: folder > playlist, smart playlist
    c.execute("INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, UUID) VALUES ('10',1,'Gigs',1,'root','p10')")
    c.execute("INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, UUID) VALUES ('11',1,'Friday Warmup',0,'10','p11')")
    c.execute("INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, UUID) VALUES ('12',2,'Bangers',0,'root','p12')")
    c.execute("INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, SmartList, UUID) VALUES ('13',3,'Top rated',4,'root','<x/>','p13')")
    for n, tid in enumerate([5, 3, 9, 1], 1):
        c.execute("INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo, UUID) VALUES (?,?,?,?,?)",
                  (f"sp{n}", "11", str(tid), n, f"sp{n}"))
    for n in range(1, 31):
        c.execute("INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo, UUID) VALUES (?,?,?,?,?)",
                  (f"sb{n}", "12", str(n + 10), n, f"sb{n}"))
    # History
    c.execute("INSERT INTO djmdHistory (ID, Seq, Name, Attribute, ParentID, DateCreated, UUID) VALUES ('h1',1,'HISTORY 2024-11-01',0,'root','2024-11-01','h1')")
    c.execute("INSERT INTO djmdHistory (ID, Seq, Name, Attribute, ParentID, DateCreated, UUID) VALUES ('h2',2,'HISTORY 2024-12-01',0,'root','2024-12-01','h2')")
    for n, tid in enumerate([1, 2, 3], 1):
        c.execute("INSERT INTO djmdSongHistory (ID, HistoryID, ContentID, TrackNo, UUID) VALUES (?,?,?,?,?)", (f"a{n}", "h1", str(tid), n, f"a{n}"))
    for n, tid in enumerate([7, 8, 4], 1):
        c.execute("INSERT INTO djmdSongHistory (ID, HistoryID, ContentID, TrackNo, UUID) VALUES (?,?,?,?,?)", (f"b{n}", "h2", str(tid), n, f"b{n}"))
    # Cues for track 1: memory cue + hot cue A + hot cue D loop
    c.execute("INSERT INTO djmdCue (ID, ContentID, InMsec, OutMsec, Kind, Comment, UUID) VALUES ('q1','1',0,-1,0,'',?)", ("q1",))
    c.execute("INSERT INTO djmdCue (ID, ContentID, InMsec, OutMsec, Kind, Comment, UUID) VALUES ('q2','1',31000,-1,1,'Drop',?)", ("q2",))
    c.execute("INSERT INTO djmdCue (ID, ContentID, InMsec, OutMsec, Kind, Comment, UUID) VALUES ('q3','1',62000,69800,5,'Loop',?)", ("q3",))
    # My tags
    c.execute("INSERT INTO djmdSongMyTag (ID, MyTagID, ContentID, TrackNo, UUID) VALUES ('t1','1','1',1,'t1')")
    c.execute("INSERT INTO djmdSongMyTag (ID, MyTagID, ContentID, TrackNo, UUID) VALUES ('t2','3','1',2,'t2')")
    db.commit()
    db.close()


def encrypt(plain, dst):
    if os.path.exists(dst):
        os.remove(dst)
    con = sqlcipher3.connect(plain)
    con.execute(f"ATTACH DATABASE '{dst}' AS enc KEY '{KEY}'")
    con.execute("SELECT sqlcipher_export('enc')")
    con.execute("DETACH DATABASE enc")
    con.close()


def make_wal(enc_src, dst_dir):
    os.makedirs(dst_dir, exist_ok=True)
    db = os.path.join(dst_dir, "master.db")
    for f in (db, db + "-wal", db + "-shm"):
        if os.path.exists(f):
            os.remove(f)
    shutil.copy(enc_src, db)
    con = sqlcipher3.connect(db)
    con.execute(f"PRAGMA key = '{KEY}'")
    con.execute("PRAGMA journal_mode = WAL")
    con.execute("PRAGMA wal_autocheckpoint = 0")
    con.execute("UPDATE djmdContent SET Title = 'Glue (WAL edit)' WHERE ID = '1'")
    con.commit()
    con.execute("INSERT INTO djmdContent (ID, Title, BPM, Length, UUID, rb_local_deleted, FolderPath, created_at, updated_at) VALUES ('999999','Only In WAL',12400,300,'w1',0,'/x.mp3','2024-01-01','2024-01-01')")
    con.commit()
    # An uncommitted change that must be ignored
    con.execute("BEGIN")
    con.execute("UPDATE djmdContent SET Title = 'Uncommitted' WHERE ID = '3'")
    # Copy while the connection is open so the WAL is not checkpointed
    shutil.copy(db, db + ".snap")
    shutil.copy(db + "-wal", db + "-wal.snap")
    con.rollback()
    con.close()
    for f in (db + "-shm",):
        if os.path.exists(f):
            os.remove(f)
    os.replace(db + ".snap", db)
    os.replace(db + "-wal.snap", db + "-wal")


def main():
    src = sys.argv[1]
    os.makedirs(OUT, exist_ok=True)
    tmp = os.path.join(OUT, "_plain.db")
    build_plain(src, tmp, 400)
    os.makedirs(os.path.join(OUT, "small"), exist_ok=True)
    encrypt(tmp, os.path.join(OUT, "small", "master.db"))
    make_wal(os.path.join(OUT, "small", "master.db"), os.path.join(OUT, "wal"))
    os.remove(tmp)
    print("fixtures written to", os.path.abspath(OUT))


if __name__ == "__main__":
    main()
