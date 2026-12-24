use base64::Engine;
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use uniqent_studio::fs_io::*;

fn b64(s: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(s)
}
fn w(path: &str, body: &str, mode: Option<u32>) -> OutputWrite {
    OutputWrite {
        path: path.into(),
        bytes_base64: b64(body.as_bytes()),
        mode,
    }
}
#[cfg(unix)]
fn mode_of(p: &std::path::Path) -> u32 {
    fs::metadata(p).unwrap().permissions().mode() & 0o777
}

#[test]
fn rejects_paths_that_leave_the_root() {
    let d = tempfile::tempdir().unwrap();
    for bad in [
        "/etc/passwd",
        "../x",
        "a/../../x",
        "a\\b",
        "",
        "./a",
        "a//b",
        "a\0b",
        "C:x",
        "skills/c:/x",
    ] {
        let err = write_outputs(d.path(), &[w(bad, "x", None)]).unwrap_err();
        assert!(err.contains(bad) || bad.is_empty(), "{err}");
    }
}

#[cfg(unix)]
#[test]
fn never_writes_through_a_symlink() {
    let outside = tempfile::tempdir().unwrap();
    let d = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), d.path().join("memories")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("t.md"), d.path().join("AGENTS.md")).unwrap();
    assert!(
        write_outputs(d.path(), &[w("memories/MEMORY.md", "x", None)])
            .unwrap_err()
            .contains("symlink")
    );
    assert!(write_outputs(d.path(), &[w("AGENTS.md", "x", None)])
        .unwrap_err()
        .contains("symlink"));
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn secret_files_end_up_owner_only_and_others_keep_their_mode() {
    let d = tempfile::tempdir().unwrap();
    fs::write(d.path().join(".env"), "OLD=1\n").unwrap();
    fs::set_permissions(d.path().join(".env"), fs::Permissions::from_mode(0o644)).unwrap();
    fs::write(d.path().join("SOUL.md"), "old").unwrap();
    fs::set_permissions(d.path().join("SOUL.md"), fs::Permissions::from_mode(0o640)).unwrap();
    write_outputs(
        d.path(),
        &[
            w(".env", "K=v\n", Some(OWNER_ONLY)),
            w("SOUL.md", "new", None),
        ],
    )
    .unwrap();
    assert_eq!(mode_of(&d.path().join(".env")), 0o600);
    assert_eq!(mode_of(&d.path().join("SOUL.md")), 0o640);
    write_outputs(d.path(), &[w("skills/x/SKILL.md", "s", None)]).unwrap();
    assert_eq!(mode_of(&d.path().join("skills/x/SKILL.md")) & 0o600, 0o600);
    assert_ne!(
        mode_of(&d.path().join("skills/x/SKILL.md")),
        0o600,
        "new non-secret files are not owner-only"
    );
}

#[cfg(unix)]
#[test]
fn a_kept_mode_drops_setuid_and_sticky_bits() {
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join("run.sh");
    fs::write(&path, "old").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o5755)).unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o7777,
        0o5755,
        "the OS kept the setuid + sticky bits on the seed"
    );
    write_outputs(d.path(), &[w("run.sh", "new", None)]).unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o7777,
        0o755
    );
}

#[test]
fn validates_everything_before_writing_anything() {
    let d = tempfile::tempdir().unwrap();
    let err =
        write_outputs(d.path(), &[w("ok.md", "x", None), w("../bad", "x", None)]).unwrap_err();
    assert!(err.contains("../bad"), "{err}");
    assert!(!d.path().join("ok.md").exists());
    assert!(write_outputs(d.path(), &[w("a.md", "x", Some(0o644))])
        .unwrap_err()
        .contains("mode"));
}

#[test]
fn rewriting_is_idempotent_and_leaves_no_temp_files() {
    let d = tempfile::tempdir().unwrap();
    let writes = [w("a/b.md", "same", None)];
    write_outputs(d.path(), &writes).unwrap();
    write_outputs(d.path(), &writes).unwrap();
    assert_eq!(fs::read_to_string(d.path().join("a/b.md")).unwrap(), "same");
    let names: Vec<_> = fs::read_dir(d.path().join("a"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(names.len(), 1, "{names:?}");
}

#[test]
fn errors_never_contain_file_content() {
    let d = tempfile::tempdir().unwrap();
    fs::create_dir(d.path().join(".env")).unwrap(); // a dir where a file must go
    let err =
        write_outputs(d.path(), &[w(".env", "SECRET_VALUE_123", Some(OWNER_ONLY))]).unwrap_err();
    assert!(
        !err.contains("SECRET_VALUE_123") && !err.contains(&b64(b"SECRET_VALUE_123")),
        "{err}"
    );
}

fn skills_find() -> FindRequest {
    FindRequest {
        dir: "skills".into(),
        file_name: Some("SKILL.md".into()),
        skip_dirs: vec!["venv".into()],
        symlinks: SymlinkPolicy::Refuse,
    }
}

#[test]
fn reads_omit_absent_files_and_finds_skip_dot_and_skip_dirs() {
    let d = tempfile::tempdir().unwrap();
    for p in ["skills/a", "skills/.git/h", "skills/venv/v", "skills/g/b"] {
        fs::create_dir_all(d.path().join(p)).unwrap();
        fs::write(d.path().join(p).join("SKILL.md"), p).unwrap();
    }
    fs::write(d.path().join("SOUL.md"), "soul").unwrap();
    let got = read_inputs(
        d.path(),
        &[
            "SOUL.md".into(),
            "missing.md".into(),
            "skills/a/SKILL.md".into(),
        ],
        &[skills_find()],
        &DEFAULT_IO_LIMITS,
    )
    .unwrap();
    let mut paths: Vec<_> = got.iter().map(|f| f.path.clone()).collect();
    paths.sort();
    assert_eq!(
        paths,
        vec!["SOUL.md", "skills/a/SKILL.md", "skills/g/b/SKILL.md"]
    );
    let soul = got.iter().find(|f| f.path == "SOUL.md").unwrap();
    assert_eq!(soul.bytes_base64, b64(b"soul"));
    // "skills/a/SKILL.md" was both named and found: returned (and counted) once.
}

/// Like the CLI's find walk: a symlink under a find dir is refused by name, never followed or
/// silently dropped (a dot-named or skip_dirs symlink is skipped before that check).
#[cfg(unix)]
#[test]
fn finds_refuse_a_symlinked_entry_by_name() {
    let outside = tempfile::tempdir().unwrap();
    fs::create_dir_all(outside.path().join("evil")).unwrap();
    fs::write(outside.path().join("evil/SKILL.md"), "x").unwrap();
    let d = tempfile::tempdir().unwrap();
    fs::create_dir_all(d.path().join("skills/a")).unwrap();
    std::os::unix::fs::symlink(outside.path(), d.path().join("skills/.hidden")).unwrap();
    std::os::unix::fs::symlink(outside.path(), d.path().join("skills/venv")).unwrap();
    assert!(read_inputs(d.path(), &[], &[skills_find()], &DEFAULT_IO_LIMITS).is_ok());

    std::os::unix::fs::symlink(outside.path(), d.path().join("skills/a/link")).unwrap();
    let err = read_inputs(d.path(), &[], &[skills_find()], &DEFAULT_IO_LIMITS).unwrap_err();
    assert!(
        err.contains("symlink") && err.contains("skills/a/link"),
        "{err}"
    );

    // An install only probes for clashing names: it passes over the link, still not following it.
    fs::write(d.path().join("skills/a/SKILL.md"), "a").unwrap();
    fs::write(d.path().join("skills/a/run.sh"), "echo").unwrap();
    let probe = |file_name: Option<String>| {
        let find = FindRequest {
            file_name,
            symlinks: SymlinkPolicy::Skip,
            ..skills_find()
        };
        let mut paths: Vec<_> = read_inputs(d.path(), &[], &[find], &DEFAULT_IO_LIMITS)
            .unwrap()
            .into_iter()
            .map(|f| f.path)
            .collect();
        paths.sort();
        paths
    };
    assert_eq!(probe(Some("SKILL.md".into())), ["skills/a/SKILL.md"]);
    assert_eq!(probe(None), ["skills/a/SKILL.md", "skills/a/run.sh"]);
}

/// The same rules as the CLI's `activeHermesHome` (packages/builder/src/detect.ts).
#[test]
fn the_active_hermes_profile_is_the_home_plain_hermes_loads() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().join(".hermes");
    let work = root.join("profiles/work");
    assert_eq!(active_hermes_home(&root).unwrap(), root);
    fs::create_dir_all(&work).unwrap();
    assert_eq!(active_hermes_home(&root).unwrap(), root);
    fs::write(root.join("active_profile"), "work\n").unwrap();
    assert_eq!(active_hermes_home(&root).unwrap(), work);
    assert_eq!(active_hermes_home(&work).unwrap(), work);
    fs::write(root.join("active_profile"), "default\n").unwrap();
    assert_eq!(active_hermes_home(&root).unwrap(), root);
    for bad in ["gone", "../../.ssh"] {
        fs::write(root.join("active_profile"), bad).unwrap();
        let err = active_hermes_home(&root).unwrap_err();
        assert!(
            err.contains(bad) && err.contains("hermes profile use default"),
            "{err}"
        );
    }
}

#[test]
fn only_granted_folders_and_framework_homes_are_allowed_roots() {
    let home = tempfile::tempdir().unwrap();
    let picked = tempfile::tempdir().unwrap();
    let env = HomeEnv {
        home: home.path().into(),
        hermes_home: None,
        openclaw_state_dir: None,
        codex_home: None,
    };
    let granted = vec![picked.path().canonicalize().unwrap()];
    // A framework home that does not exist yet is allowed (first install creates it).
    assert!(allowed_root(
        home.path().join(".hermes").to_str().unwrap(),
        &granted,
        &env
    )
    .is_ok());
    assert!(allowed_root(
        home.path().join(".openclaw/workspace").to_str().unwrap(),
        &granted,
        &env
    )
    .is_ok());
    assert!(allowed_root(
        home.path().join(".codex/skills").to_str().unwrap(),
        &granted,
        &env
    )
    .is_ok());
    assert!(allowed_root(picked.path().join("proj").to_str().unwrap(), &granted, &env).is_ok());
    for bad in [home.path().join(".ssh"), home.path().to_path_buf()] {
        let err = allowed_root(bad.to_str().unwrap(), &granted, &env).unwrap_err();
        assert!(err.contains("Choose folder"), "{err}");
    }
    assert!(allowed_root("relative/dir", &granted, &env).is_err());
    assert!(allowed_root(
        &format!("{}/.hermes/../.ssh", home.path().display()),
        &granted,
        &env
    )
    .is_err());
}

#[test]
fn read_limits_fail_loudly() {
    let d = tempfile::tempdir().unwrap();
    fs::write(d.path().join("big.md"), "x".repeat(2048)).unwrap();
    let limits = IoLimits {
        max_files: 10,
        max_file_bytes: 1024,
        max_total_bytes: 1 << 20,
    };
    assert!(read_inputs(d.path(), &["big.md".into()], &[], &limits)
        .unwrap_err()
        .contains("big.md"));
}

#[test]
fn folder_markers_name_what_exists_and_refuse_nested_names() {
    let d = tempfile::tempdir().unwrap();
    fs::create_dir(d.path().join(".claude")).unwrap();
    fs::write(d.path().join("SOUL.md"), "s").unwrap();
    let names: Vec<String> = [".claude", "openclaw.json", "SOUL.md"]
        .map(String::from)
        .into();
    assert_eq!(
        folder_markers(d.path(), &names).unwrap(),
        vec![".claude", "SOUL.md"]
    );
    assert!(folder_markers(d.path(), &["a/b".into()]).is_err());
    assert!(folder_markers(d.path(), &["..".into()]).is_err());
}

#[test]
fn rejects_duplicate_writes_and_invalid_base64_naming_only_the_path() {
    let d = tempfile::tempdir().unwrap();
    let err = write_outputs(d.path(), &[w("a.md", "x", None), w("a.md", "y", None)]).unwrap_err();
    assert!(err.contains("a.md") && err.contains("twice"), "{err}");
    let bad = OutputWrite {
        path: "b.md".into(),
        bytes_base64: "SECRET!!not-base64".into(),
        mode: None,
    };
    let err = write_outputs(d.path(), &[bad]).unwrap_err();
    assert!(err.contains("b.md") && !err.contains("SECRET"), "{err}");
    assert_eq!(fs::read_dir(d.path()).unwrap().count(), 0);
}

fn env_with(home: &std::path::Path, hermes: Option<&str>, openclaw: Option<&str>) -> HomeEnv {
    HomeEnv {
        home: home.into(),
        hermes_home: hermes.map(Into::into),
        openclaw_state_dir: openclaw.map(Into::into),
        codex_home: None,
    }
}

/// A home at `/`, at $HOME or above it would make every folder an allowed root.
#[test]
fn a_framework_home_containing_the_user_home_is_refused() {
    let home = tempfile::tempdir().unwrap();
    let ssh = home.path().join(".ssh");
    let home_str = home.path().to_str().unwrap();
    let parent = home.path().parent().unwrap().to_str().unwrap();
    for hermes in ["/", home_str, parent] {
        let env = env_with(home.path(), Some(hermes), None);
        let err = allowed_root(ssh.to_str().unwrap(), &[], &env).unwrap_err();
        assert!(err.contains("contains your home folder"), "{hermes}: {err}");
        // The other framework's home stays usable.
        assert!(allowed_root(home.path().join(".openclaw").to_str().unwrap(), &[], &env).is_ok());
    }
}

#[cfg(unix)]
#[test]
fn a_framework_home_symlinked_to_the_user_home_is_refused() {
    let home = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(home.path(), home.path().join(".hermes")).unwrap();
    let env = env_with(home.path(), None, None);
    let ssh = home.path().join(".ssh");
    let err = allowed_root(ssh.to_str().unwrap(), &[], &env).unwrap_err();
    assert!(err.contains("contains your home folder"), "{err}");
}

#[test]
fn a_relative_framework_home_blocks_only_itself_and_is_named() {
    let home = tempfile::tempdir().unwrap();
    let picked = tempfile::tempdir().unwrap();
    let granted = vec![picked.path().canonicalize().unwrap()];
    let env = env_with(home.path(), Some("relative/hermes"), None);
    let proj = picked.path().join("proj");
    assert!(allowed_root(proj.to_str().unwrap(), &granted, &env).is_ok());
    let oc = home.path().join(".openclaw");
    assert!(allowed_root(oc.to_str().unwrap(), &granted, &env).is_ok());
    let ssh = home.path().join(".ssh");
    let err = allowed_root(ssh.to_str().unwrap(), &granted, &env).unwrap_err();
    assert!(
        err.contains("Choose folder") && err.contains("relative/hermes"),
        "{err}"
    );
}

#[test]
fn a_granted_folder_does_not_allow_a_sibling_sharing_its_prefix() {
    let home = tempfile::tempdir().unwrap();
    let picked = tempfile::tempdir().unwrap();
    let granted = vec![picked.path().canonicalize().unwrap()];
    let env = env_with(home.path(), None, None);
    let sibling = format!("{}c", picked.path().display());
    assert!(allowed_root(&sibling, &granted, &env)
        .unwrap_err()
        .contains("Choose folder"));
}

/// The grant is the canonical folder picked, never re-resolved: swapping it for a symlink to
/// elsewhere must not move the grant there.
#[cfg(unix)]
#[test]
fn a_granted_folder_replaced_by_a_symlink_does_not_move_the_grant() {
    let home = tempfile::tempdir().unwrap();
    let base = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let picked = base.path().join("picked");
    fs::create_dir(&picked).unwrap();
    let granted = vec![picked.canonicalize().unwrap()];
    let env = env_with(home.path(), None, None);
    fs::remove_dir(&picked).unwrap();
    std::os::unix::fs::symlink(outside.path(), &picked).unwrap();
    for root in [picked.join("proj"), outside.path().join("proj")] {
        let err = allowed_root(root.to_str().unwrap(), &granted, &env).unwrap_err();
        assert!(err.contains("Choose folder"), "{err}");
    }
}

#[cfg(unix)]
#[test]
fn a_dangling_symlink_ancestor_is_refused() {
    let home = tempfile::tempdir().unwrap();
    let picked = tempfile::tempdir().unwrap();
    let granted = vec![picked.path().canonicalize().unwrap()];
    let env = env_with(home.path(), None, None);
    std::os::unix::fs::symlink(picked.path().join("gone"), picked.path().join("dang")).unwrap();
    let root = picked.path().join("dang/proj");
    let err = allowed_root(root.to_str().unwrap(), &granted, &env).unwrap_err();
    assert!(err.contains("dangling"), "{err}");
}

/// Granting `/`, $HOME or an ancestor of it must not make ~/.ssh or ~/.zshrc writable.
#[test]
fn a_granted_folder_containing_the_user_home_does_not_authorise_a_root() {
    let base = tempfile::tempdir().unwrap();
    let home = base.path().join("home");
    fs::create_dir(&home).unwrap();
    let env = env_with(&home, None, None);
    let ssh = home.join(".ssh");
    let canonical_home = home.canonicalize().unwrap();
    for grant in [
        std::path::PathBuf::from("/"),
        canonical_home.clone(),
        base.path().canonicalize().unwrap(),
    ] {
        let granted = vec![grant.clone()];
        let err = allowed_root(ssh.to_str().unwrap(), &granted, &env).unwrap_err();
        assert!(
            err.contains("pick a project folder inside your home") && err.contains("Choose folder"),
            "{}: {err}",
            grant.display()
        );
        // A framework home under $HOME stays allowed on its own merits.
        assert!(allowed_root(home.join(".hermes").to_str().unwrap(), &granted, &env).is_ok());
    }
    let proj = home.join("proj");
    fs::create_dir(&proj).unwrap();
    let granted = vec![proj.canonicalize().unwrap()];
    assert!(allowed_root(proj.join("sub").to_str().unwrap(), &granted, &env).is_ok());
}

#[test]
fn a_save_file_name_with_a_colon_is_refused_by_name() {
    let d = tempfile::tempdir().unwrap();
    let err = save_target(&d.path().join("a:b.uniqent")).unwrap_err();
    assert!(
        err.contains("a:b.uniqent") && err.contains("file names cannot contain ':'"),
        "{err}"
    );
    let (dir, name) = save_target(&d.path().join("brain.uniqent")).unwrap();
    assert_eq!(
        (dir, name.as_str()),
        (d.path().canonicalize().unwrap(), "brain.uniqent")
    );
}
