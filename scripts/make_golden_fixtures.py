"""Generates the multi-version "golden" Rekordbox libraries used by
packages/core/test/golden.test.ts.

Every profile holds the same synthetic music collection (with deliberately
awkward data: non-ASCII text, empty fields, deleted rows, dangling references,
streaming tracks, Windows and file:// paths, out-of-range ratings) but in a
different schema shape, so one set of expectations proves the reader behaves
the same on every library layout it may meet:

  rb6-early   Rekordbox 6 schema with optional columns/tables removed. Stands in
              for early 6.x libraries and for anything that lacks a column we
              read (the reader must degrade, never crash).
  rb6         The real Rekordbox 6 schema from pyrekordbox's test data, as is.
  rb7.0       Rekordbox 6 schema plus extra columns and tables, DBVersion 7000.
              Stands in for 7.x additions we don't know about yet.
  rb7.3-wal   The rb7.0 shape in WAL mode, as Rekordbox leaves it while open:
              committed changes only in master.db-wal plus an uncommitted tail
              that must be ignored.

IMPORTANT: these are synthetic shapes, not byte copies of libraries written by
those Rekordbox versions. Real-library verification still needs a donor
library per version (see packages/core/test/golden/README.md).

Requires: pip install sqlcipher3-binary
Usage: python3 scripts/make_golden_fixtures.py <path to pyrekordbox master_unlocked.db>
"""
import base64, os, random, shutil, sqlite3, sys, zlib

import sqlcipher3

OUT = os.path.join(os.path.dirname(__file__), "..", "packages", "core", "test", "fixtures", "golden")
BLOB = b"PN_Pq^*N>(JYe*u^8;Yg76HuZ<mR13S?=>)b9;DpoTXV(6ItkU`}8*m6tx_I{Solh_N#dfe{v="
XOR = b"657f48f84c437cc1"
KEY = zlib.decompress(bytes(b ^ XOR[i % len(XOR)] for i, b in enumerate(base64.b85decode(BLOB)))).decode()
TS = "2024-01-01 00:00:00.000 +00:00"

KEYS = ["Am", "Em", "Bm", "F#m", "Dbm", "Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm",
        "C", "G", "D", "A", "E", "B", "F#", "Db", "Ab", "Eb", "Bb", "F"]
GENRES = ["House", "Tech House", "Techno", "Disco", "Drum & Bass", "Afro House", "Garage", "Ambient"]
ARTISTS = ["Bicep", "Peggy Gou", "Fred again..", "Honey Dijon", "Kerri Chandler", "Bonobo",
           "Jayda G", "Floating Points", "Dixon", "Ross From Friends", "Café del Mar", "DJ Koze",
           "坂本龍一", "Röyksopp", "Ólafur Arnalds"]
WORDS = ["Night", "Glue", "Starry", "Baby", "Shine", "Ocean", "Drift", "Pulse", "Mirage",
         "Velvet", "Sunrise", "Echo", "Neon", "Groove", "Heat", "Fever"]
N_TRACKS = 80
SMART_XML = ('<NODE Id="900" LogicalOperator="1" AutomaticUpdate="0">'
             '<CONDITION PropertyName="genre" Operator="8" ValueUnit="" ValueLeft="house" ValueRight=""/>'
             '<CONDITION PropertyName="bpm" Operator="5" ValueUnit="" ValueLeft="12000" ValueRight="12600"/>'
             '</NODE>')


def ins(c, table, **cols):
    cols.setdefault("UUID", f"{table}-{cols['ID']}")
    have = {r[1] for r in c.execute(f'PRAGMA table_info("{table}")')}
    if "created_at" in have:
        cols.setdefault("created_at", TS)
        cols.setdefault("updated_at", TS)
    cols = {k: v for k, v in cols.items() if k in have}
    c.execute(f'INSERT INTO "{table}" ({",".join(cols)}) VALUES ({",".join("?" * len(cols))})', list(cols.values()))


def fill(db):
    """The shared synthetic collection. Deterministic."""
    rnd = random.Random(7)
    c = db.cursor()
    for t in ["djmdContent", "djmdArtist", "djmdGenre", "djmdKey", "djmdSongPlaylist", "djmdPlaylist", "djmdCue",
              "djmdHistory", "djmdSongHistory", "djmdMyTag", "djmdSongMyTag", "djmdAlbum", "djmdLabel"]:
        c.execute(f"DELETE FROM {t}")
    for i, k in enumerate(KEYS, 1):
        ins(c, "djmdKey", ID=str(i), ScaleName=k, Seq=i)
    for i, g in enumerate(GENRES, 1):
        ins(c, "djmdGenre", ID=str(i), Name=g)
    for i, a in enumerate(ARTISTS, 1):
        ins(c, "djmdArtist", ID=str(i), Name=a)
    ins(c, "djmdLabel", ID="1", Name="Ninja Tune")
    ins(c, "djmdLabel", ID="2", Name="Ninja Tune")  # duplicate label name
    ins(c, "djmdAlbum", ID="1", Name="Isles", AlbumArtistID="1")
    for i, (name, parent, attr) in enumerate([("Energy", "root", 1), ("Peak time", "1", 0), ("Warm up", "1", 0), ("Vocal", "1", 0)], 1):
        ins(c, "djmdMyTag", ID=str(i), Seq=i, Name=name, Attribute=attr, ParentID=parent)

    for i in range(1, N_TRACKS + 1):
        title = f"{rnd.choice(WORDS)} {rnd.choice(WORDS)}"
        artist = str(rnd.randint(1, len(ARTISTS)))
        bpm = rnd.choice([rnd.randint(11800, 13000), rnd.randint(16800, 17600), rnd.randint(8500, 10000)])
        path = f"/Users/dj/Music/Collection/{i:04d}.mp3"
        service, rating, comment, year, genre, key, label = 0, rnd.randint(0, 5), "", rnd.randint(1995, 2024), str(rnd.randint(1, len(GENRES))), str(rnd.randint(1, len(KEYS))), None
        if i == 1:
            title, artist, bpm, key, comment, label = "Glue", "1", 12200, "1", "great opener", "1"
        elif i == 2:
            title, artist = "Glue", "1"  # duplicate
        elif i == 3:
            title, artist, comment = "戦場のメリークリスマス", "13", "日本語のコメント 🎹"
        elif i == 4:
            title = "Ca\u0301fe\u0301 Combining Accents"  # NFD text
        elif i == 5:
            title, artist, genre, key, bpm = "", None, None, None, 0  # blanks everywhere
        elif i == 6:
            path, service = "beatport:track:1234567", 4  # streaming
        elif i == 7:
            path = "file://localhost/C:/Music/DJ%20Tools/07%20Track.mp3"  # file URL from XML import
        elif i == 8:
            path = "C:/Users/dj/Music/08.flac"  # Windows path with forward slashes
        elif i == 9:
            rating = 204  # POPM-style rating (4 stars) from tag importers
        elif i == 10:
            comment = "x" * 5000  # very long comment
        elif i == 11:
            key = "999"  # dangling KeyID
        elif i == 12:
            artist, genre = "4242", "4242"  # dangling ArtistID / GenreID
        elif i == 13:
            year = 0
        ins(c, "djmdContent", ID=str(i), Title=title, ArtistID=artist, GenreID=genre, KeyID=key, BPM=bpm,
            Length=rnd.randint(150, 600), Rating=rating, ColorID=str(rnd.randint(0, 8)), DJPlayCount=str(rnd.randint(0, 40)),
            FolderPath=path, FileNameL=os.path.basename(path), FileType=1 if i % 7 else 5, BitRate=rnd.choice([128, 256, 320]),
            StockDate=f"2024-{rnd.randint(1, 12):02d}-{rnd.randint(1, 28):02d}", DateCreated=f"2023-{rnd.randint(1, 12):02d}-01",
            ReleaseYear=year, LabelID=label, AlbumID="1" if i <= 3 else None, Analysed=0 if i % 25 == 0 else 105,
            AnalysisDataPath=f"/PIONEER/USBANLZ/{i:03d}/x/ANLZ0000.DAT", Commnt=comment, ServiceID=service, rb_local_deleted=0)
    # Soft-deleted track (must never appear)
    ins(c, "djmdContent", ID="5000", Title="Deleted Ghost", BPM=12000, Length=300, FolderPath="/x/ghost.mp3", rb_local_deleted=1)

    ins(c, "djmdPlaylist", ID="10", Seq=1, Name="Gigs", Attribute=1, ParentID="root")
    ins(c, "djmdPlaylist", ID="11", Seq=1, Name="Friday Warmup", Attribute=0, ParentID="10")
    ins(c, "djmdPlaylist", ID="12", Seq=2, Name="Bangers 🔥", Attribute=0, ParentID="root")
    ins(c, "djmdPlaylist", ID="13", Seq=3, Name="House 120-126", Attribute=4, ParentID="root", SmartList=SMART_XML)
    ins(c, "djmdPlaylist", ID="14", Seq=4, Name="Broken smart list", Attribute=4, ParentID="root", SmartList="<not xml")
    ins(c, "djmdPlaylist", ID="15", Seq=5, Name="Orphan child", Attribute=0, ParentID="777")  # parent missing
    ins(c, "djmdPlaylist", ID="16", Seq=6, Name="Deleted list", Attribute=0, ParentID="root", rb_local_deleted=1)
    ins(c, "djmdPlaylist", ID="17", Seq=7, Name="Empty", Attribute=0, ParentID="root")
    for n, tid in enumerate([5, 3, 9, 1], 1):
        ins(c, "djmdSongPlaylist", ID=f"sp{n}", PlaylistID="11", ContentID=str(tid), TrackNo=n)
    for n in range(1, 21):
        ins(c, "djmdSongPlaylist", ID=f"sb{n}", PlaylistID="12", ContentID=str(n + 20), TrackNo=n)
    ins(c, "djmdSongPlaylist", ID="sbx", PlaylistID="12", ContentID="5000", TrackNo=21)  # points at deleted track
    ins(c, "djmdSongPlaylist", ID="sby", PlaylistID="12", ContentID="88888", TrackNo=22)  # points at nothing
    ins(c, "djmdSongPlaylist", ID="sbz", PlaylistID="12", ContentID="2", TrackNo=23, rb_local_deleted=1)
    ins(c, "djmdSongPlaylist", ID="so1", PlaylistID="15", ContentID="1", TrackNo=1)

    ins(c, "djmdHistory", ID="h0", Seq=0, Name="2024", Attribute=1, ParentID="root", DateCreated="2024-01-01")
    ins(c, "djmdHistory", ID="h1", Seq=1, Name="HISTORY 2024-11-01", Attribute=0, ParentID="h0", DateCreated="2024-11-01")
    ins(c, "djmdHistory", ID="h2", Seq=2, Name="HISTORY 2024-12-01", Attribute=0, ParentID="h0", DateCreated=None)
    ins(c, "djmdHistory", ID="h3", Seq=3, Name="HISTORY 2024-12-24", Attribute=0, ParentID="h0", DateCreated="2024-12-24")
    for n, tid in enumerate([1, 2, 3, 1], 1):  # repeat play
        ins(c, "djmdSongHistory", ID=f"a{n}", HistoryID="h1", ContentID=str(tid), TrackNo=n)
    for n, tid in enumerate([7, 8, 4, 88888], 1):
        ins(c, "djmdSongHistory", ID=f"b{n}", HistoryID="h2", ContentID=str(tid), TrackNo=n)

    ins(c, "djmdCue", ID="q1", ContentID="1", InMsec=0, OutMsec=-1, Kind=0, Comment="")
    ins(c, "djmdCue", ID="q2", ContentID="1", InMsec=31000, OutMsec=-1, Kind=1, Comment="Drop", Color=1)
    ins(c, "djmdCue", ID="q3", ContentID="1", InMsec=62000, OutMsec=69800, Kind=5, Comment="Loop")
    ins(c, "djmdCue", ID="q4", ContentID="1", InMsec=90000, OutMsec=-1, Kind=9, Comment="H")
    ins(c, "djmdCue", ID="q5", ContentID="3", InMsec=1000, OutMsec=-1, Kind=1, Comment="サビ")
    ins(c, "djmdCue", ID="q6", ContentID="1", InMsec=5000, OutMsec=-1, Kind=2, Comment="deleted", rb_local_deleted=1)

    ins(c, "djmdSongMyTag", ID="t1", MyTagID="2", ContentID="1", TrackNo=1)
    ins(c, "djmdSongMyTag", ID="t2", MyTagID="4", ContentID="1", TrackNo=2)
    ins(c, "djmdSongMyTag", ID="t3", MyTagID="3", ContentID="3", TrackNo=1)
    ins(c, "djmdSongMyTag", ID="t4", MyTagID="99", ContentID="3", TrackNo=2)  # unknown tag
    db.commit()


def drop_columns(db, table, columns):
    have = [r[1] for r in db.execute(f'PRAGMA table_info("{table}")')]
    for col in columns:
        if col in have:
            for (idx,) in db.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql LIKE ?",
                                     (table, f'%"{col}"%')).fetchall() + db.execute(
                    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql LIKE ?", (table, f'%({col}%')).fetchall():
                db.execute(f'DROP INDEX IF EXISTS "{idx}"')
            db.execute(f'ALTER TABLE "{table}" DROP COLUMN "{col}"')
    db.commit()


def profile_rb6_early(db):
    drop_columns(db, "djmdContent", ["ServiceID", "ReleaseDate", "FileNameL", "Analysed", "ComposerID", "OrgArtistID",
                                     "DateCreated", "LyricStatus", "ISRC", "rb_LocalFolderPath", "SrcID", "SrcTitle",
                                     "SrcArtistName", "SrcAlbumName", "SrcLength"])
    drop_columns(db, "djmdPlaylist", ["SmartList"])
    for t in ["djmdMyTag", "djmdSongMyTag", "djmdColor", "djmdAlbum", "djmdCloudProperty", "djmdRecommendLike"]:
        db.execute(f'DROP TABLE IF EXISTS "{t}"')
    db.commit()


def profile_rb7(db):
    db.execute('ALTER TABLE djmdContent ADD COLUMN "FutureColumn7" VARCHAR(255) DEFAULT NULL')
    db.execute('ALTER TABLE djmdContent ADD COLUMN "CloudSyncState" INTEGER DEFAULT 0')
    db.execute('ALTER TABLE djmdPlaylist ADD COLUMN "FutureFlags" INTEGER DEFAULT 0')
    db.execute('CREATE TABLE "djmdFutureFeature" (ID VARCHAR(255) PRIMARY KEY, Payload BLOB, created_at TEXT, updated_at TEXT)')
    db.execute("INSERT INTO djmdFutureFeature VALUES ('1', x'00ff', ?, ?)", (TS, TS))
    db.execute("UPDATE djmdProperty SET DBVersion = '7000'")
    db.commit()


def encrypt(plain, dst):
    if os.path.exists(dst):
        os.remove(dst)
    con = sqlcipher3.connect(plain)
    con.execute(f"ATTACH DATABASE '{dst}' AS enc KEY '{KEY}'")
    con.execute("SELECT sqlcipher_export('enc')")
    con.execute("DETACH DATABASE enc")
    con.close()


def make_wal(enc_src, dst_dir):
    db = os.path.join(dst_dir, "master.db")
    if os.path.abspath(enc_src) != os.path.abspath(db):
        shutil.copy(enc_src, db)
    con = sqlcipher3.connect(db)
    con.execute(f"PRAGMA key = '{KEY}'")
    con.execute("PRAGMA journal_mode = WAL")
    con.execute("PRAGMA wal_autocheckpoint = 0")
    # Committed but not checkpointed: must be visible.
    con.execute("UPDATE djmdContent SET Title = 'Glue (WAL edit)', Rating = 5 WHERE ID = '1'")
    con.commit()
    con.execute("INSERT INTO djmdContent (ID, Title, BPM, Length, UUID, rb_local_deleted, FolderPath, created_at, updated_at) "
                "VALUES ('999999','Only In WAL',12400,300,'w1',0,'/x/wal.mp3',?,?)", (TS, TS))
    con.execute("INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo, UUID, created_at, updated_at) "
                "VALUES ('walsp','17','999999',1,'walsp',?,?)", (TS, TS))
    con.commit()
    # Uncommitted: must be ignored.
    con.execute("BEGIN")
    con.execute("UPDATE djmdContent SET Title = 'Uncommitted' WHERE ID = '3'")
    shutil.copy(db, db + ".snap")
    shutil.copy(db + "-wal", db + "-wal.snap")
    con.rollback()
    con.close()
    for f in (db + "-shm", db + "-wal"):
        if os.path.exists(f):
            os.remove(f)
    os.replace(db + ".snap", db)
    os.replace(db + "-wal.snap", db + "-wal")


def main():
    src = sys.argv[1]
    os.makedirs(OUT, exist_ok=True)
    profiles = [("rb6-early", [profile_rb6_early]), ("rb6", []), ("rb7.0", [profile_rb7]), ("rb7.3-wal", [profile_rb7])]
    for name, transforms in profiles:
        d = os.path.join(OUT, name)
        if os.path.isdir(d):
            shutil.rmtree(d)
        os.makedirs(d)
        tmp = os.path.join(d, "_plain.db")
        shutil.copy(src, tmp)
        db = sqlite3.connect(tmp)
        fill(db)
        for t in transforms:
            t(db)
        db.execute("VACUUM")
        db.close()
        enc = os.path.join(d, "master.db")
        encrypt(tmp, enc)
        os.remove(tmp)
        if name.endswith("-wal"):
            make_wal(enc, d)
        print("wrote", os.path.abspath(d))


if __name__ == "__main__":
    main()
