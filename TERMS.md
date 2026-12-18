# Manatee Wallet Terms of Use

Last updated: 18 December 2026

Manatee Wallet is free, open-source software for the Stellar network. These terms cover the wallet (app.manateewallet.com and testnet.manateewallet.com), the recovery tool (recovery.manateewallet.com and its downloadable file), the website manateewallet.com, the Manatee Wallet SDK and the wallet's smart contracts. Together they are called "Manatee Wallet" below.

By using Manatee Wallet, or by accepting these terms where the wallet asks you to, you agree to these terms. If you do not agree, do not use it.

## 1. Who we are

Manatee Wallet is published by Lightsail Network, an open-source project on GitHub. Lightsail Network is not a company, a partnership or any other legal entity. "We" is shorthand for the people who maintain Manatee Wallet, each acting on their own.

The software is free to use. We do not hold, send, exchange or manage assets for anyone. We are not your agent, broker, custodian, fiduciary or adviser, and we have no duty to maintain, monitor or update Manatee Wallet or to recover a wallet.

The contracts we publish have no administrator. We cannot pause or change them. Upgrading your account needs a signature under your account's own rules.

## 2. Your wallet is yours alone

- Your wallet is a smart contract account on the Stellar network. It is designed so that only your passkeys and your recovery code control it.
- Your passkeys are kept by your device or password manager, and your recovery code by you. Neither is sent to us.
- We cannot move, freeze or return your assets, cancel or reverse a transaction, or restore access to a wallet.
- If you lose every passkey and your recovery code, your assets are lost for good. Nobody can help you, us included.
- Anyone who gets your recovery code can take everything in your wallet. We will never ask you to send it to us, and manateewallet.com sends no email. Type it only into the wallet or a copy of the recovery tool that you trust.

## 3. What you are responsible for

- Keeping your recovery code secret and safe, and keeping your devices and password manager secure.
- Checking the address in your browser before you use a passkey or type your recovery code.
- Checking every transaction before you approve it: the recipient, the Muxed ID or memo, the asset, the amount, and the site that asks for it. Transactions on Stellar are final.
- Following the laws that apply to you, including tax and sanctions laws. Do not use Manatee Wallet if the law does not allow you to.
- Your own decisions. Nothing in Manatee Wallet is financial, legal or tax advice.

## 4. Risks

You use Manatee Wallet at your own risk. The risks include these:

- **Software.** Manatee Wallet and the code it builds on may contain bugs. Its smart contracts hold your assets and have not had a formal security audit. A flaw could cost you everything in your wallet.
- **Post-quantum protection.** It relies on new cryptography and new standards. We do not promise that it, or any other protection in the wallet, will hold.
- **Web wallet.** The wallet runs in your browser. It depends on the website serving the right code and on your browser, device and password manager. If any of them is compromised, you can lose your assets.
- **Passkeys and the domain.** Your passkeys work only on app.manateewallet.com (testnet.manateewallet.com on the test network). If that domain stops working, your passkeys stop working with it, and only your recovery code and the recovery tool can reach your assets. If someone else takes over the domain, they can show you a false page and ask for your passkey. If you suspect that, stop using the site.
- **Sites you connect to.** A site can be malicious. Approving its request can move your assets, now or later: an allowance lets the site's contract spend without asking again until it expires. The wallet checks the form of a request, not whether the site is safe.
- **Relay account.** It pays network fees and handles transfers with exchanges and classic wallets. It is protected by a software key, not by a passkey. If that key is exposed, everything in the Relay account can be taken, including a transfer that is passing through it. A transfer through it takes more than one transaction and can stop halfway, with the funds left in the Relay account. Until the setup of a new wallet is complete, your recovery code alone cannot reach the XLM you sent to the Relay account: you need the passkey and the browser you started with, where you can finish the setup. Send only a small amount to activate a wallet. The Stellar network also keeps part of that balance locked, and you may not get it back.
- **Labels and hints.** Exchange names, the asset list and memo hints can be wrong or out of date. Check the address and the memo with the recipient.
- **The network.** We do not run the Stellar network. Its fees, rules and availability can change, and that can affect your wallet.
- **Upgrades.** We may publish new versions of the wallet's contracts. Whether to upgrade your account is your decision. New features may need the upgrade.
- **Testnet.** Assets on the test network have no value.

## 5. What may stop

- We may change or shut down the website, the wallet, the default RPC endpoint and the hosted recovery tool at any time, without notice. We do not promise that any of them stays available, or that we keep developing Manatee Wallet.
- The wallet works with other Stellar RPC endpoints. On mainnet the default is rpc.lightsail.network, a free public service that Lightsail Network runs separately from the wallet. It comes with no promise, and sections 9 and 10 apply to it as well.
- The wallet depends on shared contracts on Stellar, some of them published by others, that need a renewal fee from time to time. Anyone can pay it. Nobody has to, us included. If it lapses, wallets may stop working until someone pays to restore the contracts.
- The recovery tool is a single open-source file that anyone can download and keep. It is designed to work without our website, with your recovery code and a Stellar RPC endpoint. We do not promise that it will always work. Keeping a copy of the tool, together with your recovery code, is up to you.

## 6. Other people's services

Manatee Wallet lets you reach things we do not control: tokens and their issuers, sites you connect your wallet to, exchanges, other RPC providers, block explorers, browsers and password managers. Showing an asset or a link is not a recommendation. Some issuers can freeze or take back their assets. What you approve for a site is between you and that site.

## 7. Fees

We charge no fees today. If a feature ever has a fee, the wallet shows it before you approve. Your Relay account pays the network fees, and the Stellar network keeps a minimum balance locked in it. Neither goes to us.

## 8. Privacy

- Manatee Wallet has no accounts, and we do not ask for your name, email or other personal details. Your settings and contacts are stored in your browser.
- We may count how Manatee Wallet is used, from public Stellar data and from the visit statistics of our websites.
- Treat everything on Stellar as public and permanent: your addresses, balances, transactions and memos, the names of your passkeys, and the link between your wallet and its Relay account.
- The hosting provider and the RPC endpoint receive your IP address and your requests, which can show your wallet address. The default mainnet RPC endpoint is run by Lightsail Network. You can set another one in Settings.

## 9. No warranty

The source code of Manatee Wallet is under the MIT License. Nothing in these terms limits the rights that license gives you.

**TO THE FULLEST EXTENT THE LAW ALLOWS, MANATEE WALLET IS PROVIDED "AS IS" AND "AS AVAILABLE", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, NON-INFRINGEMENT, SECURITY, ACCURACY AND AVAILABILITY.**

## 10. No liability

**TO THE FULLEST EXTENT THE LAW ALLOWS, NO COPYRIGHT HOLDER, MAINTAINER, CONTRIBUTOR OR OPERATOR OF MANATEE WALLET OR LIGHTSAIL NETWORK IS LIABLE FOR ANY LOSS OR DAMAGE, DIRECT, INDIRECT OR CONSEQUENTIAL, THAT COMES FROM USING OR NOT BEING ABLE TO USE MANATEE WALLET.** This includes lost assets, lost access, mistaken or failed transactions, bugs, attacks and outages, and it applies whatever the legal basis of the claim, negligence included, even if the loss could have been foreseen. "Operator" includes whoever runs the websites, the domains and the default RPC endpoint. Each of these people can rely on these terms on their own.

If you are not happy with Manatee Wallet, your only remedy is to stop using it.

If the law does not allow this exclusion in full, the total liability of all of them together, for all your claims combined, is limited to 100 US dollars.

To the fullest extent the law allows, you must bring any claim within one year after it arises, and only for yourself, not as part of a class or group action.

Nothing in these terms excludes liability that the law does not allow to be excluded, such as liability for fraud or intentional harm, and nothing takes away rights that the law does not allow you to give up. If part of these terms is not valid, the rest still applies.

## 11. Changes

We may change these terms. The date at the top shows the latest version, and the history is public in the GitHub repository. A change applies to your use from the date it is posted. If you do not agree with it, stop using Manatee Wallet.

## 12. Contact

Open an issue at github.com/lightsail-network/manatee-wallet. Issues are public: never post your recovery code there. These terms are in English only.
