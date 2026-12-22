//! WebAssembly bindings around OpenMLS (RFC 9420).
//!
//! This crate holds no policy and does no I/O. It exposes one MLS group at a time as an
//! object that can be loaded from and saved to a byte string. Who may do what in a group is
//! decided by the TypeScript side (`web/src/core/policy.ts`), which inspects every commit with
//! the data returned by [`Group::receive`] *before* calling [`Group::accept`].

mod storage;

use openmls::prelude::tls_codec::{Deserialize as _, Serialize as _};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use serde::{Deserialize, Serialize};
use serde_bytes::ByteBuf;
use wasm_bindgen::prelude::*;

/// ChaCha20-Poly1305 rather than AES: WebAssembly has no AES instructions, and a table-based
/// AES would leak timing.
const SUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519;

/// Group context extension (private-use range) that carries the group's shared settings.
/// Being part of the group context, every member provably agrees on its content.
const META: u16 = 0xF5C1;

/// Messages are padded to a multiple of this, hiding their exact length.
const PADDING: usize = 256;

type Res<T> = Result<T, JsError>;

fn fail(context: &'static str) -> impl Fn(&dyn std::fmt::Debug) -> JsError {
    move |error| JsError::new(&format!("{context}: {error:?}"))
}

macro_rules! check {
    ($context:literal, $result:expr) => {
        $result.map_err(|e| fail($context)(&e))?
    };
}

fn to_js<T: Serialize>(value: &T) -> Res<JsValue> {
    let serializer = serde_wasm_bindgen::Serializer::new()
        .serialize_missing_as_null(true)
        .serialize_maps_as_objects(true);
    Ok(check!("serialize", value.serialize(&serializer)))
}

// ─── Identity ────────────────────────────────────────────────────────────────

/// The device's signature key pair and its credential.
#[wasm_bindgen]
pub struct Identity {
    signer: SignatureKeyPair,
    credential: CredentialWithKey,
}

#[wasm_bindgen]
impl Identity {
    #[wasm_bindgen(constructor)]
    pub fn new(credential: Vec<u8>, public_key: Vec<u8>, private_key: Vec<u8>) -> Identity {
        let credential = CredentialWithKey {
            credential: BasicCredential::new(credential).into(),
            signature_key: public_key.clone().into(),
        };
        let signer =
            SignatureKeyPair::from_raw(SUITE.signature_algorithm(), private_key, public_key);
        Identity { signer, credential }
    }

    /// Creates single-use key packages, or one reusable fallback if `last_resort` is set.
    pub fn key_packages(&self, count: usize, last_resort: bool) -> Res<JsValue> {
        let mut packages = Vec::with_capacity(count);
        for _ in 0..count {
            let provider = OpenMlsRustCrypto::default();
            let mut builder = KeyPackage::builder().leaf_node_capabilities(capabilities());
            if last_resort {
                builder = builder.mark_as_last_resort();
            }
            let bundle = check!(
                "key package",
                builder.build(SUITE, &provider, &self.signer, self.credential.clone())
            );
            let package = bundle.key_package();
            let reference = check!("key package", package.hash_ref(provider.crypto()));
            packages.push(NewKeyPackage {
                reference: ByteBuf::from(reference.as_slice()),
                public: ByteBuf::from(check!("key package", package.tls_serialize_detached())),
                private: ByteBuf::from(storage::dump(provider.storage())),
            });
        }
        to_js(&packages)
    }
}

#[derive(Serialize)]
struct NewKeyPackage {
    reference: ByteBuf,
    public: ByteBuf,
    private: ByteBuf,
}

fn capabilities() -> Capabilities {
    Capabilities::new(
        None,
        Some(&[SUITE]),
        Some(&[ExtensionType::Unknown(META), ExtensionType::LastResort]),
        None,
        None,
    )
}

fn parse_key_package(bytes: &[u8]) -> Res<KeyPackage> {
    let package = check!("key package", KeyPackageIn::tls_deserialize_exact(bytes));
    let provider = OpenMlsRustCrypto::default();
    Ok(check!(
        "key package",
        package.validate(provider.crypto(), ProtocolVersion::Mls10)
    ))
}

/// Validates a key package and returns the device it claims to belong to.
#[wasm_bindgen]
pub fn inspect_key_package(bytes: &[u8]) -> Res<JsValue> {
    let package = parse_key_package(bytes)?;
    let leaf = package.leaf_node();
    to_js(&Device::new(
        leaf.credential(),
        leaf.signature_key().as_slice(),
    ))
}

/// References of the key packages a welcome was encrypted to.
#[wasm_bindgen]
pub fn welcome_references(welcome: &[u8]) -> Res<JsValue> {
    let references: Vec<ByteBuf> = parse_welcome(welcome)?
        .secrets()
        .iter()
        .map(|secret| ByteBuf::from(secret.new_member().as_slice()))
        .collect();
    to_js(&references)
}

fn parse_message(bytes: &[u8]) -> Res<MlsMessageBodyIn> {
    Ok(check!("parse", MlsMessageIn::tls_deserialize_exact(bytes)).extract())
}

fn parse_welcome(bytes: &[u8]) -> Res<Welcome> {
    match parse_message(bytes)? {
        MlsMessageBodyIn::Welcome(welcome) => Ok(welcome),
        _ => Err(JsError::new("not a welcome")),
    }
}

// ─── Groups ──────────────────────────────────────────────────────────────────

/// A credential and signature key, exactly as presented. Verifying that the credential's
/// certificate covers the key is up to the caller.
#[derive(Serialize)]
struct Device {
    credential: ByteBuf,
    key: ByteBuf,
}

impl Device {
    fn new(credential: &Credential, key: &[u8]) -> Self {
        Device {
            credential: ByteBuf::from(credential.serialized_content()),
            key: ByteBuf::from(key),
        }
    }
}

#[derive(Serialize)]
struct GroupMember {
    index: u32,
    #[serde(flatten)]
    device: Device,
}

#[derive(Serialize)]
struct AddedDevice {
    /// Leaf index of the member that proposed this.
    by: u32,
    #[serde(flatten)]
    device: Device,
}

#[derive(Serialize)]
struct RemovedMember {
    /// Leaf index of the member that proposed this, or null in an external commit.
    by: Option<u32>,
    index: u32,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Incoming {
    Message {
        sender: u32,
        body: ByteBuf,
    },
    /// Our own message, echoed by the server. It cannot be decrypted and need not be.
    Own,
    /// A member asks to be removed together with its account's other devices.
    Leaving {
        sender: u32,
        index: u32,
    },
    /// Someone else's commit. It has no effect until `accept` is called.
    Commit {
        /// Null when a device joins by external commit.
        sender: Option<u32>,
        /// New leaf of the committer, or of the joining device.
        leaf: Option<Device>,
        added: Vec<AddedDevice>,
        removed: Vec<RemovedMember>,
        /// New group settings, if the commit changes them.
        meta: Option<ByteBuf>,
    },
}

#[derive(Deserialize)]
struct Changes {
    add: Vec<ByteBuf>,
    remove: Vec<u32>,
    meta: Option<ByteBuf>,
}

#[derive(Serialize)]
struct Commit {
    commit: ByteBuf,
    welcome: Option<ByteBuf>,
    #[serde(rename = "groupInfo")]
    group_info: ByteBuf,
}

/// One MLS group together with its private key material.
#[wasm_bindgen]
pub struct Group {
    group: MlsGroup,
    provider: OpenMlsRustCrypto,
    staged: Option<Box<StagedCommit>>,
    invited_by: Option<u32>,
}

impl Group {
    fn new(group: MlsGroup, provider: OpenMlsRustCrypto) -> Group {
        Group {
            group,
            provider,
            staged: None,
            invited_by: None,
        }
    }
}

#[wasm_bindgen]
impl Group {
    pub fn create(identity: &Identity, id: &[u8], meta: Vec<u8>) -> Res<Group> {
        let provider = OpenMlsRustCrypto::default();
        let config = MlsGroupCreateConfig::builder()
            .ciphersuite(SUITE)
            .capabilities(capabilities())
            .wire_format_policy(MIXED_CIPHERTEXT_WIRE_FORMAT_POLICY)
            .padding_size(PADDING)
            .max_past_epochs(PAST_EPOCHS)
            .sender_ratchet_configuration(ratchet())
            .use_ratchet_tree_extension(true)
            .with_group_context_extensions(meta_extensions(meta)?)
            .build();
        let group = check!(
            "create",
            MlsGroup::new_with_group_id(
                &provider,
                &identity.signer,
                &config,
                GroupId::from_slice(id),
                identity.credential.clone(),
            )
        );
        Ok(Group::new(group, provider))
    }

    /// Joins with a welcome. `key_package` is the private part of the key package it refers to.
    pub fn join(key_package: &[u8], welcome: &[u8]) -> Res<Group> {
        let provider = storage::provider(key_package)?;
        let welcome = parse_welcome(welcome)?;
        let staged = check!(
            "join",
            StagedWelcome::new_from_welcome(&provider, &join_config(), welcome, None)
        );
        let invited_by = staged.welcome_sender_index().u32();
        let mut group = Group::new(check!("join", staged.into_group(&provider)), provider);
        group.invited_by = Some(invited_by);
        Ok(group)
    }

    /// Joins without help from other members, using the group info. The caller must publish the
    /// returned commit; until the server accepts it, the group must not be stored.
    pub fn join_external(identity: &Identity, group_info: &[u8]) -> Res<ExternalJoin> {
        let provider = OpenMlsRustCrypto::default();
        let MlsMessageBodyIn::GroupInfo(info) = parse_message(group_info)? else {
            return Err(JsError::new("not a group info"));
        };
        let builder = check!(
            "external join",
            MlsGroup::external_commit_builder()
                .with_config(join_config())
                .build_group(&provider, info, identity.credential.clone())
        );
        let leaf = LeafNodeParameters::builder()
            .with_capabilities(capabilities())
            .build();
        let builder = check!(
            "external join",
            builder
                .leaf_node_parameters(leaf)
                .load_psks(provider.storage())
        );
        let builder = check!(
            "external join",
            builder.build(provider.rand(), provider.crypto(), &identity.signer, |_| {
                true
            })
        );
        let (group, bundle) = check!("external join", builder.finalize(&provider));
        let (commit, _, info) = bundle.into_messages();
        Ok(ExternalJoin {
            commit: check!("external join", commit.to_bytes()),
            group_info: check!(
                "external join",
                info.ok_or(JsError::new("missing group info"))?.to_bytes()
            ),
            group: Some(Group::new(group, provider)),
        })
    }

    pub fn load(id: &[u8], saved: &[u8]) -> Res<Group> {
        let provider = storage::provider(saved)?;
        let group = check!(
            "load",
            MlsGroup::load(provider.storage(), &GroupId::from_slice(id))
        );
        let group = group.ok_or(JsError::new("load: group not found"))?;
        Ok(Group::new(group, provider))
    }

    pub fn save(&self) -> Vec<u8> {
        storage::dump(self.provider.storage())
    }

    pub fn id(&self) -> Vec<u8> {
        self.group.group_id().to_vec()
    }

    /// Leaf index of the member whose welcome we joined with. Not preserved by `save`.
    pub fn invited_by(&self) -> Option<u32> {
        self.invited_by
    }

    pub fn epoch(&self) -> f64 {
        self.group.epoch().as_u64() as f64
    }

    /// False once this device has been removed.
    pub fn active(&self) -> bool {
        self.group.is_active()
    }

    pub fn own_index(&self) -> u32 {
        self.group.own_leaf_index().u32()
    }

    pub fn meta(&self) -> Option<Vec<u8>> {
        read_meta(self.group.extensions())
    }

    pub fn members(&self) -> Res<JsValue> {
        let members: Vec<GroupMember> = self
            .group
            .members()
            .map(|member| GroupMember {
                index: member.index.u32(),
                device: Device::new(&member.credential, &member.signature_key),
            })
            .collect();
        to_js(&members)
    }

    /// Whether members have asked to leave and a commit is needed before anything can be sent.
    pub fn has_proposals(&self) -> bool {
        self.group.has_pending_proposals()
    }

    pub fn has_pending_commit(&self) -> bool {
        self.group.pending_commit().is_some()
    }

    pub fn encrypt(&mut self, identity: &Identity, body: &[u8]) -> Res<Vec<u8>> {
        let message = check!(
            "encrypt",
            self.group
                .create_message(&self.provider, &identity.signer, body)
        );
        Ok(check!("encrypt", message.to_bytes()))
    }

    /// Prepares a commit. Once the server has put exactly these bytes into the group log, and
    /// everything before them has been received, call `apply_commit`.
    pub fn commit(&mut self, identity: &Identity, changes: JsValue) -> Res<JsValue> {
        let changes: Changes = check!("commit", serde_wasm_bindgen::from_value(changes));
        let add = changes
            .add
            .iter()
            .map(|bytes| parse_key_package(bytes))
            .collect::<Res<Vec<_>>>()?;
        let mut builder = self
            .group
            .commit_builder()
            .force_self_update(true)
            .propose_adds(add)
            .propose_removals(changes.remove.into_iter().map(LeafNodeIndex::new));
        if let Some(meta) = changes.meta {
            builder = check!(
                "commit",
                builder.propose_group_context_extensions(meta_extensions(meta.into_vec())?)
            );
        }
        let builder = check!("commit", builder.load_psks(self.provider.storage()));
        let builder = check!(
            "commit",
            builder.create_group_info(true).build(
                self.provider.rand(),
                self.provider.crypto(),
                &identity.signer,
                |_| true,
            )
        );
        let bundle = check!("commit", builder.stage_commit(&self.provider));
        let (commit, welcome, info) = bundle.into_messages();
        let welcome = match welcome {
            Some(welcome) => Some(ByteBuf::from(check!("commit", welcome.to_bytes()))),
            None => None,
        };
        let info = info.ok_or(JsError::new("commit: missing group info"))?;
        to_js(&Commit {
            commit: ByteBuf::from(check!("commit", commit.to_bytes())),
            welcome,
            group_info: ByteBuf::from(check!("commit", info.to_bytes())),
        })
    }

    pub fn apply_commit(&mut self) -> Res<()> {
        check!("apply", self.group.merge_pending_commit(&self.provider));
        Ok(())
    }

    /// Drops a commit the server refused.
    pub fn discard_commit(&mut self) -> Res<()> {
        check!(
            "discard",
            self.group.clear_pending_commit(self.provider.storage())
        );
        Ok(())
    }

    /// Asks the remaining members to remove the device at `index`.
    pub fn propose_removal(&mut self, identity: &Identity, index: u32) -> Res<Vec<u8>> {
        let (message, _) = check!(
            "propose",
            self.group.propose_remove_member(
                &self.provider,
                &identity.signer,
                LeafNodeIndex::new(index),
            )
        );
        Ok(check!("propose", message.to_bytes()))
    }

    /// Processes one entry of the group log. Commits by others are only staged.
    pub fn receive(&mut self, body: &[u8]) -> Res<JsValue> {
        self.staged = None;
        let message = match parse_message(body)? {
            MlsMessageBodyIn::PrivateMessage(message) => ProtocolMessage::from(message),
            MlsMessageBodyIn::PublicMessage(message) => ProtocolMessage::from(message),
            _ => return Err(JsError::new("receive: unexpected message type")),
        };
        let is_commit = message.content_type() == ContentType::Commit;
        let processed = check!(
            "receive",
            self.group.process_message(&self.provider, message)
        );
        let sender = match processed.sender() {
            Sender::Member(index) => Some(index.u32()),
            Sender::NewMemberCommit => None,
            _ => return Err(JsError::new("receive: unexpected sender")),
        };
        let incoming = match (processed.into_content(), sender) {
            (ProcessedMessageContent::ApplicationMessage(message), Some(sender)) => {
                Incoming::Message {
                    sender,
                    body: ByteBuf::from(message.into_bytes()),
                }
            }
            (ProcessedMessageContent::ProposalMessage(proposal), Some(sender)) => {
                let Proposal::Remove(remove) = proposal.proposal() else {
                    return Err(JsError::new("receive: unsupported proposal"));
                };
                let index = remove.removed().u32();
                // Only an account removing its own devices. The rest of the check is the caller's.
                if self.credential_at(index) != self.credential_at(sender) {
                    return Err(JsError::new("receive: proposal removes another account"));
                }
                check!(
                    "receive",
                    self.group
                        .store_pending_proposal(self.provider.storage(), *proposal)
                );
                Incoming::Leaving { sender, index }
            }
            (ProcessedMessageContent::OwnPrivateMessage, _) if !is_commit => Incoming::Own,
            (ProcessedMessageContent::StagedCommitMessage(commit), sender) => {
                let incoming = describe(&commit, sender)?;
                self.staged = Some(commit);
                incoming
            }
            _ => return Err(JsError::new("receive: unsupported content")),
        };
        to_js(&incoming)
    }

    /// Applies the commit returned by the last `receive`.
    pub fn accept(&mut self) -> Res<()> {
        let commit = self
            .staged
            .take()
            .ok_or(JsError::new("accept: nothing staged"))?;
        check!(
            "accept",
            self.group.merge_staged_commit(&self.provider, *commit)
        );
        Ok(())
    }

    /// Derives a key that is known to exactly the current members and changes with every commit.
    pub fn export_secret(&self, label: &str, length: usize) -> Res<Vec<u8>> {
        Ok(check!(
            "export",
            self.group
                .export_secret(self.provider.crypto(), label, &[], length)
        ))
    }

    fn credential_at(&self, index: u32) -> Option<Vec<u8>> {
        // The account key is the first 32 bytes of the credential, see `web/src/core/identity.ts`.
        let member = self.group.member(LeafNodeIndex::new(index))?;
        member.serialized_content().get(..32).map(<[u8]>::to_vec)
    }
}

/// Result of [`Group::join_external`].
#[wasm_bindgen]
pub struct ExternalJoin {
    #[wasm_bindgen(getter_with_clone)]
    pub commit: Vec<u8>,
    #[wasm_bindgen(getter_with_clone, js_name = groupInfo)]
    pub group_info: Vec<u8>,
    group: Option<Group>,
}

#[wasm_bindgen]
impl ExternalJoin {
    pub fn take_group(&mut self) -> Res<Group> {
        self.group.take().ok_or(JsError::new("group already taken"))
    }
}

/// Lists everything a commit changes and refuses proposal types Splince never sends.
fn describe(commit: &StagedCommit, sender: Option<u32>) -> Res<Incoming> {
    let member = |sender: &Sender| match sender {
        Sender::Member(index) => Some(index.u32()),
        _ => None,
    };
    let (mut added, mut removed, mut meta) = (Vec::new(), Vec::new(), None);
    for queued in commit.queued_proposals() {
        let by = member(queued.sender());
        match queued.proposal() {
            Proposal::Add(add) => {
                let leaf = add.key_package().leaf_node();
                added.push(AddedDevice {
                    by: by.ok_or(JsError::new("commit: external add"))?,
                    device: Device::new(leaf.credential(), leaf.signature_key().as_slice()),
                });
            }
            Proposal::Remove(remove) => {
                removed.push(RemovedMember {
                    by,
                    index: remove.removed().u32(),
                });
            }
            Proposal::GroupContextExtensions(_) => {
                let value = read_meta(commit.group_context().extensions());
                meta = Some(ByteBuf::from(
                    value.ok_or(JsError::new("commit: missing meta"))?,
                ));
            }
            Proposal::ExternalInit(_) if sender.is_none() => {}
            _ => return Err(JsError::new("commit: unsupported proposal")),
        }
    }
    let leaf = commit
        .update_path_leaf_node()
        .map(|leaf| Device::new(leaf.credential(), leaf.signature_key().as_slice()));
    Ok(Incoming::Commit {
        sender,
        leaf,
        added,
        removed,
        meta,
    })
}

/// Messages encrypted just before a commit may be ordered after it.
const PAST_EPOCHS: usize = 4;

fn ratchet() -> SenderRatchetConfiguration {
    // The server delivers in order, so few keys are kept; a long absence may skip many.
    SenderRatchetConfiguration::new(8, 5000)
}

fn join_config() -> MlsGroupJoinConfig {
    MlsGroupJoinConfig::builder()
        .wire_format_policy(MIXED_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .padding_size(PADDING)
        .max_past_epochs(PAST_EPOCHS)
        .sender_ratchet_configuration(ratchet())
        .use_ratchet_tree_extension(true)
        .build()
}

/// Every member must support the settings extension, or it could not be changed later.
fn meta_extensions(meta: Vec<u8>) -> Res<Extensions<GroupContext>> {
    let required = RequiredCapabilitiesExtension::new(&[ExtensionType::Unknown(META)], &[], &[]);
    Ok(check!(
        "meta",
        Extensions::from_vec(vec![
            Extension::RequiredCapabilities(required),
            Extension::Unknown(META, UnknownExtension(meta)),
        ])
    ))
}

fn read_meta(extensions: &Extensions<GroupContext>) -> Option<Vec<u8>> {
    extensions
        .unknown(META)
        .map(|extension| extension.0.clone())
}

// ─── Passphrase hashing ──────────────────────────────────────────────────────

/// Argon2id with 64 MiB and 3 passes, for the app lock.
#[wasm_bindgen]
pub fn argon2id(passphrase: &[u8], salt: &[u8]) -> Res<Vec<u8>> {
    let params = check!("argon2", argon2::Params::new(64 * 1024, 3, 1, Some(32)));
    let hasher = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key = vec![0; 32];
    check!(
        "argon2",
        hasher.hash_password_into(passphrase, salt, &mut key)
    );
    Ok(key)
}
