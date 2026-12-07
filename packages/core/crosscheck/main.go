// Independent check of spec/vectors/*.json using only the Go standard library
// (Go 1.27+ for crypto/mldsa). It shares no code with @manatee/core: every
// value is recomputed from the inputs in the vector files, following
// spec/formats.md and spec/derivation.md. Unicode normalisation and the BIP-39
// checksum are checked by normalise.py, since Go's standard library has no NFKD.
//
//	cd packages/core/crosscheck && go run .
package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/mldsa"
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

var failures, checks int

func check(what string, got, want []byte) {
	checks++
	if !bytes.Equal(got, want) {
		failures++
		fmt.Printf("FAIL %s\n  got  %x\n  want %x\n", what, got, want)
	}
}

func checkStr(what, got, want string) {
	checks++
	if got != want {
		failures++
		fmt.Printf("FAIL %s\n  got  %s\n  want %s\n", what, got, want)
	}
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func unhex(s string) []byte { return must(hex.DecodeString(s)) }

func sum256(parts ...[]byte) []byte {
	h := sha256.New()
	for _, p := range parts {
		h.Write(p)
	}
	return h.Sum(nil)
}

func u32(v uint32) []byte { return binary.BigEndian.AppendUint32(nil, v) }

func cat(parts ...[]byte) []byte { return bytes.Join(parts, nil) }

func hkdf32(ikm, info []byte) []byte {
	return must(hkdf.Key(sha512.New, ikm, nil, string(info), 32))
}

// --- StrKey (SEP-23) ---

func crc16(data []byte) uint16 {
	var crc uint16
	for _, b := range data {
		crc ^= uint16(b) << 8
		for i := 0; i < 8; i++ {
			if crc&0x8000 != 0 {
				crc = crc<<1 ^ 0x1021
			} else {
				crc <<= 1
			}
		}
	}
	return crc
}

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

func strkey(version byte, payload []byte) string {
	body := append([]byte{version}, payload...)
	c := crc16(body)
	return b32.EncodeToString(append(body, byte(c), byte(c>>8)))
}

func gAddr(pk []byte) string { return strkey(6<<3, pk) }
func cAddr(id []byte) string { return strkey(2<<3, id) }

func decodeStrkey(s string) (byte, []byte) {
	raw := must(b32.DecodeString(s))
	body := raw[:33]
	c := crc16(body)
	if raw[33] != byte(c) || raw[34] != byte(c>>8) {
		panic("bad strkey checksum " + s)
	}
	return body[0], body[1:]
}

// XDR(ScVal::Address(addr))
func scvAddress(addr string) []byte {
	v, payload := decodeStrkey(addr)
	switch v {
	case 2 << 3:
		return cat(u32(18), u32(1), payload)
	case 6 << 3:
		return cat(u32(18), u32(0), u32(0), payload)
	}
	panic("unsupported strkey")
}

// --- vector files ---

func load(dir, name string, v any) {
	must(0, json.Unmarshal(must(os.ReadFile(filepath.Join(dir, name))), v))
}

type mlKey struct {
	Info            string `json:"info"`
	InfoHex         string `json:"info_hex"`
	SeedHex         string `json:"seed_hex"`
	PublicKeyHex    string `json:"public_key_hex"`
	PublicKeySHA256 string `json:"public_key_sha256_hex"`
	KeyDataHex      string `json:"key_data_hex"`
}

type edKey struct {
	Info         string `json:"info"`
	InfoHex      string `json:"info_hex"`
	Index        int    `json:"index"`
	SeedHex      string `json:"seed_hex"`
	PublicKeyHex string `json:"public_key_hex"`
	Address      string `json:"address"`
}

func mlPub(seed []byte) []byte {
	return must(mldsa.NewPrivateKey(mldsa.MLDSA87(), seed)).PublicKey().Bytes()
}

func edPub(seed []byte) []byte { return ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey) }

func main() {
	dir := filepath.Join("..", "..", "..", "spec", "vectors")
	if len(os.Args) > 1 {
		dir = os.Args[1]
	}

	var rec struct {
		Cases []struct {
			Normalised string `json:"normalised"`
			Seed64Hex  string `json:"seed64_hex"`
			Signing    mlKey  `json:"recovery_signing_key"`
			Lookup     edKey  `json:"lookup_key"`
			Backup     edKey  `json:"backup_fee_signer"`
			KeyData    struct {
				FeeAccountHex string `json:"fee_account_public_key_hex"`
				KeyDataHex    string `json:"key_data_hex"`
			} `json:"recovery_key_data"`
		} `json:"cases"`
	}
	load(dir, "recovery-code.json", &rec)
	for i, c := range rec.Cases {
		n := fmt.Sprintf("recovery[%d]", i)
		seed64 := must(pbkdf2.Key(sha512.New, c.Normalised, []byte("mnemonic"), 2048, 64))
		check(n+" seed64", seed64, unhex(c.Seed64Hex))
		ml := hkdf32(seed64, []byte("manatee-wallet/recovery/ml-dsa-87/v1"))
		checkStr(n+" signing info", c.Signing.Info, "manatee-wallet/recovery/ml-dsa-87/v1")
		check(n+" signing seed", ml, unhex(c.Signing.SeedHex))
		pk := mlPub(ml)
		check(n+" signing pk", pk, unhex(c.Signing.PublicKeyHex))
		check(n+" signing pk sha256", sum256(pk), unhex(c.Signing.PublicKeySHA256))
		lk := hkdf32(seed64, []byte("manatee-wallet/recovery/index-ed25519/v1"))
		check(n+" lookup seed", lk, unhex(c.Lookup.SeedHex))
		check(n+" lookup pk", edPub(lk), unhex(c.Lookup.PublicKeyHex))
		bk := hkdf32(seed64, []byte("manatee-wallet/recovery/fee-signer-ed25519/v1"))
		check(n+" backup seed", bk, unhex(c.Backup.SeedHex))
		bpk := edPub(bk)
		check(n+" backup pk", bpk, unhex(c.Backup.PublicKeyHex))
		checkStr(n+" backup address", gAddr(bpk), c.Backup.Address)
		kd := cat(sum256(pk), []byte{0x01, 0x57, 0x01}, bpk, unhex(c.KeyData.FeeAccountHex))
		check(n+" recovery key_data", kd, unhex(c.KeyData.KeyDataHex))
	}

	var pass struct {
		Cases []struct {
			PrfHex        string `json:"prf_hex"`
			ContractIDHex string `json:"contract_id_hex"`
			Address       string `json:"contract_address"`
			Hardening     mlKey  `json:"hardening_key"`
			Fee           edKey  `json:"fee_key"`
		} `json:"cases"`
	}
	load(dir, "passkey.json", &pass)
	for i, c := range pass.Cases {
		n := fmt.Sprintf("passkey[%d]", i)
		prf, cid := unhex(c.PrfHex), unhex(c.ContractIDHex)
		checkStr(n+" contract address", cAddr(cid), c.Address)
		hInfo := cat([]byte("manatee-wallet/hardening/ml-dsa-87/v1"), cid)
		check(n+" hardening info", hInfo, unhex(c.Hardening.InfoHex))
		hs := hkdf32(prf, hInfo)
		check(n+" hardening seed", hs, unhex(c.Hardening.SeedHex))
		hpk := mlPub(hs)
		check(n+" hardening pk", hpk, unhex(c.Hardening.PublicKeyHex))
		check(n+" hardening pk sha256", sum256(hpk), unhex(c.Hardening.PublicKeySHA256))
		check(n+" hardening key_data", cat(sum256(hpk), []byte{0x01, 0x57, 0x02}), unhex(c.Hardening.KeyDataHex))
		fInfo := cat([]byte("manatee-wallet/fee/ed25519/v1"), cid, []byte{0x00})
		check(n+" fee info", fInfo, unhex(c.Fee.InfoHex))
		fs := hkdf32(prf, fInfo)
		check(n+" fee seed", fs, unhex(c.Fee.SeedHex))
		fpk := edPub(fs)
		check(n+" fee pk", fpk, unhex(c.Fee.PublicKeyHex))
		checkStr(n+" fee address", gAddr(fpk), c.Fee.Address)
	}

	var enc struct {
		UserID struct {
			Valid []struct {
				ContractIDHex string `json:"contract_id_hex"`
				RandomHex     string `json:"random_hex"`
				UserIDHex     string `json:"user_id_hex"`
			} `json:"valid"`
		} `json:"user_id"`
		P256 struct {
			Valid []struct {
				PublicKeyHex    string `json:"public_key_hex"`
				FeePublicKeyHex string `json:"fee_public_key_hex"`
				CredentialIDHex string `json:"credential_id_hex"`
				KeyDataHex      string `json:"key_data_hex"`
			} `json:"valid"`
			Invalid []struct {
				Reason     string `json:"reason"`
				KeyDataHex string `json:"key_data_hex"`
			} `json:"invalid"`
		} `json:"p256_key_data"`
	}
	load(dir, "encodings.json", &enc)
	for i, c := range enc.UserID.Valid {
		check(fmt.Sprintf("user_id[%d]", i), cat([]byte{0x01}, unhex(c.ContractIDHex), unhex(c.RandomHex)), unhex(c.UserIDHex))
	}
	p256pk := must(ecdh.P256().NewPrivateKey(bytes.Repeat([]byte{7}, 32))).PublicKey().Bytes()
	for i, c := range enc.P256.Valid {
		n := fmt.Sprintf("p256_key_data[%d]", i)
		check(n+" public key", unhex(c.PublicKeyHex), p256pk)
		kd := cat(unhex(c.PublicKeyHex), unhex(c.FeePublicKeyHex), unhex(c.CredentialIDHex))
		check(n, kd, unhex(c.KeyDataHex))
		checks++
		if len(kd) > 256 || len(unhex(c.CredentialIDHex)) > 159 {
			failures++
			fmt.Println("FAIL", n, "too long")
		}
	}
	for _, c := range enc.P256.Invalid {
		kd := unhex(c.KeyDataHex)
		_, pointErr := ecdh.P256().NewPublicKey(kd[:min(65, len(kd))])
		bad := len(kd) < 98 || len(kd) > 256 || pointErr != nil
		checks++
		if !bad {
			failures++
			fmt.Println("FAIL invalid p256 key_data accepted:", c.Reason)
		}
	}

	var msg struct {
		MlDsa struct {
			Context      string `json:"context"`
			PkSHA256     string `json:"public_key_sha256_hex"`
			MessageHex   string `json:"message_hex"`
			SignatureHex string `json:"signature_hex"`
		} `json:"ml_dsa_signature"`
		RecoveryIndex []struct {
			Seed       string `json:"lookup_secret_seed_hex"`
			Pk         string `json:"lookup_public_key_hex"`
			Index      string `json:"index_contract"`
			Account    string `json:"account"`
			IndexXdr   string `json:"index_contract_scval_xdr_hex"`
			AccountXdr string `json:"account_scval_xdr_hex"`
			Preimage   string `json:"preimage_hex"`
			Message    string `json:"message_hex"`
			Signature  string `json:"signature_hex"`
		} `json:"recovery_index"`
		Deploy []struct {
			Seed     string `json:"ephemeral_secret_seed_hex"`
			Pk       string `json:"ephemeral_public_key_hex"`
			Deployer string `json:"deployer"`
			DepXdr   string `json:"deployer_scval_xdr_hex"`
			Wasm     string `json:"wasm_hash_hex"`
			Args     []struct {
				XdrHex string `json:"xdr_hex"`
			} `json:"constructor_args"`
			VecXdr    string `json:"constructor_args_vec_xdr_hex"`
			ArgsHash  string `json:"constructor_args_hash_hex"`
			Preimage  string `json:"preimage_hex"`
			Message   string `json:"message_hex"`
			Signature string `json:"signature_hex"`
			Salt      string `json:"salt_hex"`
			Account   map[string]struct {
				Passphrase string `json:"network_passphrase"`
				ContractID string `json:"contract_id_hex"`
				Address    string `json:"address"`
			} `json:"account"`
		} `json:"deploy"`
	}
	load(dir, "messages.json", &msg)

	// Section 6: deterministic ML-DSA-87 signature with context, by the recovery key of case 1.
	sk := must(mldsa.NewPrivateKey(mldsa.MLDSA87(), unhex(rec.Cases[0].Signing.SeedHex)))
	check("ml_dsa pk", sum256(sk.PublicKey().Bytes()), unhex(msg.MlDsa.PkSHA256))
	opts := &mldsa.Options{Context: msg.MlDsa.Context}
	checkStr("ml_dsa context", msg.MlDsa.Context, "manatee-wallet/v1")
	sig := must(sk.SignDeterministic(unhex(msg.MlDsa.MessageHex), opts))
	check("ml_dsa deterministic signature", sig, unhex(msg.MlDsa.SignatureHex))
	checks++
	if err := mldsa.Verify(sk.PublicKey(), unhex(msg.MlDsa.MessageHex), unhex(msg.MlDsa.SignatureHex), opts); err != nil {
		failures++
		fmt.Println("FAIL ml_dsa verify:", err)
	}
	checks++
	if mldsa.Verify(sk.PublicKey(), unhex(msg.MlDsa.MessageHex), unhex(msg.MlDsa.SignatureHex), nil) == nil {
		failures++
		fmt.Println("FAIL ml_dsa signature verifies without context")
	}

	for i, c := range msg.RecoveryIndex {
		n := fmt.Sprintf("recovery_index[%d]", i)
		check(n+" index xdr", scvAddress(c.Index), unhex(c.IndexXdr))
		check(n+" account xdr", scvAddress(c.Account), unhex(c.AccountXdr))
		pre := cat([]byte("manatee-wallet/recovery-index/v1"), scvAddress(c.Index), scvAddress(c.Account))
		check(n+" preimage", pre, unhex(c.Preimage))
		m := sum256(pre)
		check(n+" message", m, unhex(c.Message))
		key := ed25519.NewKeyFromSeed(unhex(c.Seed))
		check(n+" lookup pk", key.Public().(ed25519.PublicKey), unhex(c.Pk))
		check(n+" signature", ed25519.Sign(key, m), unhex(c.Signature))
	}

	for i, c := range msg.Deploy {
		n := fmt.Sprintf("deploy[%d]", i)
		key := ed25519.NewKeyFromSeed(unhex(c.Seed))
		epk := []byte(key.Public().(ed25519.PublicKey))
		check(n+" ephemeral pk", epk, unhex(c.Pk))
		check(n+" deployer xdr", scvAddress(c.Deployer), unhex(c.DepXdr))
		vec := cat(u32(16), u32(1), u32(uint32(len(c.Args))))
		for _, a := range c.Args {
			vec = cat(vec, unhex(a.XdrHex))
		}
		check(n+" vec xdr", vec, unhex(c.VecXdr))
		check(n+" args hash", sum256(vec), unhex(c.ArgsHash))
		pre := cat([]byte("manatee-wallet/deploy/v1"), scvAddress(c.Deployer), epk, unhex(c.Wasm), sum256(vec))
		check(n+" preimage", pre, unhex(c.Preimage))
		m := sum256(pre)
		check(n+" message", m, unhex(c.Message))
		check(n+" signature", ed25519.Sign(key, m), unhex(c.Signature))
		check(n+" salt", epk, unhex(c.Salt))
		_, deployerID := decodeStrkey(c.Deployer)
		for net, a := range c.Account {
			// HashIDPreimage: ENVELOPE_TYPE_CONTRACT_ID(8) || networkID || FROM_ADDRESS(0) || SCAddress || salt
			id := sum256(u32(8), sum256([]byte(a.Passphrase)), u32(0), u32(1), deployerID, epk)
			check(n+" "+net+" contract id", id, unhex(a.ContractID))
			checkStr(n+" "+net+" address", cAddr(id), a.Address)
		}
	}

	fmt.Printf("%d checks, %d failures\n", checks, failures)
	if failures > 0 || !strings.HasPrefix(gAddr(make([]byte, 32)), "GAAAA") {
		os.Exit(1)
	}
}
