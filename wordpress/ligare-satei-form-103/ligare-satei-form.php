<?php
/**
 * Plugin Name: Ligare 無料査定フォーム
 * Description: 売却ページ用の簡易無料査定フォーム。ショートコード [ligare_satei_form] で設置。必須はお名前と電話番号のみ。送信内容はメール通知と管理画面「査定依頼」に保存。
 * Version: 1.0.8
 * Author: Ligare Japan
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class Ligare_Satei_Form {

	const CPT        = 'ligare_satei';
	const NONCE      = 'ligare_satei_nonce';
	const OPTION_KEY = 'ligare_satei_options';
	const VERSION    = '1.0.8';
	const HONEYPOT   = 'ligare_hp_field';
	// reCAPTCHA v3（キーは Contact Form 7 の設定から読む。値はここに書かない）
	const RC_FIELD     = 'ligare_rc';
	const RC_ACTION    = 'satei_submit';
	const RC_THRESHOLD = 0.5; // この点数未満を「要確認」にする
	// ChatGPT 広告（OpenAI）の計測。ピクセルIDは設定画面で直せる（空なら何も出さない）
	const OAI_PIXEL_DEFAULT = 'VNAfDDdehuNro1yEkeUiaf';
	/*
	 * 社内システム（app.ligarejapan.com の「査定の申込」）へ申込を送る（1.0.7）。
	 * 鍵は wp-config.php の define( 'LIGARE_PM_INQUIRY_SECRET', '…' ); か、管理画面「査定依頼 → 設定 → 社内システムの鍵」で入れる（1.0.8）。
	 * wp-config.php に書いてあれば、そちらを使う（管理画面で入れた鍵は使わない）。
	 * 管理画面で入れた鍵は wp_options（自動で読み込まない）にだけ置き、画面・ログ・メールには二度と出さない（ここにも書かない）。
	 * 鍵が無ければ何も送らない。送れなかった分は WP-Cron で5分ごとに送り直し、24時間で諦める。
	 * 送り先は既定のまま（試すときだけ wp-config.php の LIGARE_PM_INQUIRY_URL で替えられる）。
	 */
	const PM_URL_DEFAULT = 'https://app.ligarejapan.com/lp/hp-inquiry';
	const PM_CRON_HOOK   = 'ligare_satei_pm_retry';
	const PM_SCHEDULE    = 'ligare_pm_5min';
	const PM_GIVE_UP     = 86400; // 24時間
	const PM_BATCH       = 20;    // 1回の送り直しで送る数
	// 広告の印（LP と同じ10個）。クリックIDは英数字と . _ - だけ・英字1つ以上・256字まで。utm は制御文字を落として200字まで
	const AD_KEYS       = array( 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid', 'yclid', 'oppref' );
	const CLICK_ID_KEYS = array( 'gclid', 'gbraid', 'wbraid', 'yclid', 'oppref' );
	const CLICK_ID_RE   = '/^(?=[A-Za-z0-9._-]*[A-Za-z])[A-Za-z0-9._-]{1,256}$/';
	// 管理画面で入れる社内システムの鍵（1.0.8）。値は自動で読み込まない別の option に置く（設定の配列には入れない）
	const PM_SECRET_OPTION    = 'ligare_satei_pm_secret';
	const PM_SECRET_AT_OPTION = 'ligare_satei_pm_secret_at'; // 最後に入れた・入れ替えた日時（値そのものではない）
	const PM_SECRET_RE        = '/^[\x21-\x7E]{32,256}$/'; // 空白なしの英数字・記号 32〜256字（社内システムは32字以上）

	public function __construct() {
		add_action( 'init', array( $this, 'register_cpt' ) );
		add_action( 'template_redirect', array( $this, 'guard_direct_thanks' ) );
		add_shortcode( 'ligare_satei_form', array( $this, 'render_form' ) );
		add_action( 'admin_post_nopriv_ligare_satei_submit', array( $this, 'handle_submit' ) );
		add_action( 'admin_post_ligare_satei_submit', array( $this, 'handle_submit' ) );
		add_action( 'wp_enqueue_scripts', array( $this, 'enqueue' ) );
		add_action( 'admin_menu', array( $this, 'settings_menu' ) );
		add_action( 'admin_init', array( $this, 'settings_init' ) );
		add_filter( 'manage_' . self::CPT . '_posts_columns', array( $this, 'admin_columns' ) );
		add_action( 'manage_' . self::CPT . '_posts_custom_column', array( $this, 'admin_column_content' ), 10, 2 );
		add_filter( 'post_row_actions', array( $this, 'row_actions' ), 10, 2 );
		add_action( 'admin_post_ligare_satei_mark', array( $this, 'handle_mark' ) );
		add_filter( 'views_edit-' . self::CPT, array( $this, 'list_views' ) );
		add_action( 'pre_get_posts', array( $this, 'filter_list' ) );
		add_action( 'wp_head', array( $this, 'openai_pixel_head' ), 1 );
		// 社内システムへの送信（1.0.7）
		add_filter( 'cron_schedules', array( $this, 'pm_cron_schedules' ) );
		add_action( 'init', array( $this, 'pm_ensure_cron' ) );
		add_action( self::PM_CRON_HOOK, array( $this, 'pm_retry' ) );
		add_action( 'admin_post_ligare_satei_pm_resend', array( $this, 'handle_pm_resend' ) );
		add_action( 'admin_post_ligare_satei_pm_secret', array( $this, 'handle_pm_secret' ) );
		// HP の記事など、フォームの無いページに広告から来ても印を覚える（1.0.8）
		add_action( 'wp_footer', array( $this, 'ad_keep_footer' ), 99 );
	}

	/* ---------- 設定 ---------- */

	private function options() {
		$defaults = array(
			'notify_email' => get_option( 'admin_email' ),
			'phone'        => '03-6823-2760',
			'hours'        => '平日 10:00〜19:00',
			'thanks_text'  => 'お申し込みありがとうございます。担当者より1営業日以内にご連絡いたします。',
			'openai_pixel_id' => self::OAI_PIXEL_DEFAULT,
		);
		return wp_parse_args( get_option( self::OPTION_KEY, array() ), $defaults );
	}

	public function settings_menu() {
		add_submenu_page(
			'edit.php?post_type=' . self::CPT,
			'査定フォーム設定',
			'設定',
			'manage_options',
			'ligare-satei-settings',
			array( $this, 'settings_page' )
		);
	}

	public function settings_init() {
		register_setting( 'ligare_satei', self::OPTION_KEY, array( $this, 'sanitize_options' ) );
	}

	public function sanitize_options( $input ) {
		return array(
			'notify_email' => sanitize_text_field( $input['notify_email'] ?? '' ),
			'phone'        => sanitize_text_field( $input['phone'] ?? '' ),
			'hours'        => sanitize_text_field( $input['hours'] ?? '' ),
			'thanks_text'  => sanitize_textarea_field( $input['thanks_text'] ?? '' ),
			'openai_pixel_id' => self::clean_pixel_id( $input['openai_pixel_id'] ?? '' ),
		);
	}

	public function settings_page() {
		$o = $this->options();
		?>
		<div class="wrap">
			<h1>査定フォーム設定</h1>
			<p>固定ページや投稿に <code>[ligare_satei_form]</code> と書くとフォームが表示されます。</p>
			<form method="post" action="options.php">
				<?php settings_fields( 'ligare_satei' ); ?>
				<table class="form-table">
					<tr><th>通知先メール</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[notify_email]" value="<?php echo esc_attr( $o['notify_email'] ); ?>"><p class="description">複数ある場合はカンマ区切り</p></td></tr>
					<tr><th>電話番号</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[phone]" value="<?php echo esc_attr( $o['phone'] ); ?>"></td></tr>
					<tr><th>受付時間</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[hours]" value="<?php echo esc_attr( $o['hours'] ); ?>"></td></tr>
					<tr><th>送信完了メッセージ</th><td><textarea class="large-text" rows="3" name="<?php echo self::OPTION_KEY; ?>[thanks_text]"><?php echo esc_textarea( $o['thanks_text'] ); ?></textarea></td></tr>
					<tr><th>OpenAI ピクセルID</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[openai_pixel_id]" value="<?php echo esc_attr( $o['openai_pixel_id'] ); ?>"><p class="description">ChatGPT 広告の成果の計測に使います（フォームのあるページだけに出します）。空にすると計測のタグを出しません。英数字と _ - だけ使えます。</p></td></tr>
				</table>
				<?php submit_button(); ?>
			</form>
			<?php $this->pm_secret_section(); ?>
		</div>
		<?php
	}

	/* 社内システムの鍵（1.0.8）。値は表示しない（入れたかどうか・いつ入れたかだけ） */
	private function pm_secret_section() {
		$src    = self::pm_secret_source();
		$at     = (string) get_option( self::PM_SECRET_AT_OPTION, '' );
		$notice = isset( $_GET['pm_key'] ) ? sanitize_key( wp_unslash( $_GET['pm_key'] ) ) : '';
		$msgs   = array(
			'saved'   => array( 'success', '鍵を保存しました。社内システムの app.env の HP_INQUIRY_SECRET も同じ値にしてください。' ),
			'deleted' => array( 'success', '管理画面で入れた鍵を消しました。社内システムへの送信は止まります（HP のメールは今までどおり届きます）。' ),
			'invalid' => array( 'error', '保存しませんでした。鍵は、空白を含まない英数字・記号で32字以上（256字まで）にしてください。' ),
			'empty'   => array( 'error', '鍵が空です。今の鍵は変えていません。' ),
		);
		?>
		<h2 id="ligare-pm-key">社内システムの鍵</h2>
		<p>HP の査定フォームの申込を、社内システム（app.ligarejapan.com の「査定の申込」）へ送るときの署名の鍵です。社内システムの app.env の <code>HP_INQUIRY_SECRET</code> と同じ値にします。</p>
		<?php if ( isset( $msgs[ $notice ] ) ) : ?>
			<div class="notice notice-<?php echo esc_attr( $msgs[ $notice ][0] ); ?>"><p><?php echo esc_html( $msgs[ $notice ][1] ); ?></p></div>
		<?php endif; ?>
		<p><strong>今の状態：</strong>
		<?php
		if ( 'config' === $src ) {
			echo esc_html( 'wp-config.php の鍵を使っています（ここで入れた鍵は使いません）。' );
		} elseif ( 'config_invalid' === $src ) {
			echo esc_html( 'wp-config.php に鍵が書いてありますが、32字に足りないため送っていません（ここで入れた鍵は使いません）。' );
		} elseif ( 'option' === $src ) {
			echo esc_html( '設定済み' . ( '' !== $at ? '（' . $at . ' に入れました）' : '' ) . '。鍵の値は表示しません。' );
		} else {
			echo esc_html( '未設定（社内システムへは送っていません。HP のメールと「査定依頼」への保存は今までどおりです）。' );
		}
		?>
		</p>
		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
			<input type="hidden" name="action" value="ligare_satei_pm_secret">
			<?php wp_nonce_field( 'ligare_satei_pm_secret' ); ?>
			<table class="form-table">
				<tr><th><label for="ligare-pm-secret"><?php echo 'option' === $src ? '新しい鍵（入れ替え）' : '鍵'; ?></label></th><td>
					<input type="password" id="ligare-pm-secret" class="regular-text" name="pm_secret" value="" autocomplete="new-password" spellcheck="false">
					<p class="description">貼り付けて保存すると、今の鍵と入れ替わります。保存したあとは、この画面にも二度と表示しません（忘れたら、作り直して入れ替えてください）。</p>
				</td></tr>
			</table>
			<p class="submit">
				<button type="submit" name="pm_do" value="save" class="button button-primary">鍵を保存する</button>
				<?php if ( 'none' !== $src ) : ?>
				<button type="submit" name="pm_do" value="delete" class="button" onclick="return window.confirm('管理画面で入れた鍵を消しますか？ 社内システムへの送信が止まります。');">管理画面で入れた鍵を消す</button>
				<?php endif; ?>
			</p>
		</form>
		<?php
	}

	public function handle_pm_secret() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( '権限がありません', 403 );
		}
		check_admin_referer( 'ligare_satei_pm_secret' );
		$do     = isset( $_POST['pm_do'] ) ? sanitize_key( wp_unslash( $_POST['pm_do'] ) ) : '';
		$result = 'invalid';
		if ( 'delete' === $do ) {
			delete_option( self::PM_SECRET_OPTION );
			delete_option( self::PM_SECRET_AT_OPTION );
			$result = 'deleted';
		} else {
			// 鍵は sanitize_text_field を通さない（記号を変えない）。前後の空白だけ除き、形を確かめる。値はどこにも書き出さない
			$raw = isset( $_POST['pm_secret'] ) ? trim( (string) wp_unslash( $_POST['pm_secret'] ) ) : '';
			if ( '' === $raw ) {
				$result = 'empty';
			} elseif ( 1 === preg_match( self::PM_SECRET_RE, $raw ) ) {
				// 自動で読み込まない option として置き直す（update_option は既にある行の autoload を変えないことがあるため）
				delete_option( self::PM_SECRET_OPTION );
				add_option( self::PM_SECRET_OPTION, $raw, '', 'no' );
				update_option( self::PM_SECRET_AT_OPTION, current_time( 'Y-m-d H:i' ), false );
				$result = 'saved';
			}
			unset( $raw );
		}
		wp_safe_redirect( add_query_arg( array( 'post_type' => self::CPT, 'page' => 'ligare-satei-settings', 'pm_key' => $result ), admin_url( 'edit.php' ) ) . '#ligare-pm-key' );
		exit;
	}

	/* ---------- 保存先（管理画面「査定依頼」） ---------- */

	public function register_cpt() {
		register_post_type(
			self::CPT,
			array(
				'labels'       => array(
					'name'          => '査定依頼',
					'singular_name' => '査定依頼',
					'menu_name'     => '査定依頼',
				),
				'public'       => false,
				'show_ui'      => true,
				'show_in_menu' => true,
				'menu_icon'    => 'dashicons-clipboard',
				'supports'     => array( 'title' ),
				'capability_type' => 'post',
				'capabilities' => array( 'create_posts' => 'do_not_allow' ),
				'map_meta_cap' => true,
			)
		);
		register_post_type(
			'ligare_satei_bot',
			array(
				'labels'          => array(
					'name'          => 'ボット記録',
					'singular_name' => 'ボット記録',
					'menu_name'     => 'ボット記録',
				),
				'public'          => false,
				'show_ui'         => true,
				'show_in_menu'    => 'edit.php?post_type=' . self::CPT,
				'supports'        => array( 'title' ),
				'capability_type' => 'post',
				'capabilities'    => array( 'create_posts' => 'do_not_allow' ),
				'map_meta_cap'    => true,
			)
		);
	}

	public function admin_columns( $columns ) {
		return array(
			'cb'      => $columns['cb'],
			'title'   => 'お名前',
			'suspect' => '要確認',
			'tel'     => '電話番号',
			'address' => '物件の所在地',
			'contact' => '希望連絡方法',
			'page'    => '送信元ページ',
			'pm'      => '社内システム',
			'date'    => '受付日時',
		);
	}

	public function admin_column_content( $col, $post_id ) {
		switch ( $col ) {
			case 'suspect':
				if ( get_post_meta( $post_id, 'spam_suspect', true ) ) {
					echo '<strong style="color:#b32d2e;">' . esc_html( '要確認' ) . '</strong><br><small>' . esc_html( '迷惑送信の疑い' ) . '</small>';
					$why = get_post_meta( $post_id, 'spam_reason', true );
					if ( '' !== (string) $why ) {
						echo '<br><small>' . esc_html( $why ) . '</small>';
					}
				} else {
					$cleared = get_post_meta( $post_id, 'spam_cleared', true );
					if ( '' !== (string) $cleared ) {
						echo '<small>' . esc_html( '通常に戻し済み（' . $cleared . '）' ) . '</small>';
					}
				}
				$unverified = get_post_meta( $post_id, 'recaptcha_unverified', true );
				if ( '' !== (string) $unverified ) {
					echo '<br><small style="color:#8a6100;">' . esc_html( 'reCAPTCHA未確認（' . $unverified . '）' ) . '</small>';
				}
				$score = get_post_meta( $post_id, 'recaptcha_score', true );
				if ( '' !== (string) $score ) {
					echo '<br><small>' . esc_html( 'reCAPTCHA点数 ' . $score ) . '</small>';
				}
				break;
			case 'tel':
				$tel = get_post_meta( $post_id, 'tel', true );
				echo '<a href="tel:' . esc_attr( preg_replace( '/[^0-9+]/', '', $tel ) ) . '">' . esc_html( $tel ) . '</a>';
				break;
			case 'address':
				echo esc_html( get_post_meta( $post_id, 'address', true ) );
				break;
			case 'contact':
				echo esc_html( get_post_meta( $post_id, 'contact', true ) );
				$t = get_post_meta( $post_id, 'time', true );
				if ( $t ) {
					echo '<br><small>' . esc_html( $t ) . '</small>';
				}
				break;
			case 'page':
				echo esc_html( get_post_meta( $post_id, 'source', true ) );
				break;
			case 'pm':
				$this->pm_column( $post_id );
				break;
		}
	}

	/* 一覧の上の「すべて｜公開済み」の並びに「reCAPTCHA未確認 (件数)」を足す */
	public function list_views( $views ) {
		$q       = new WP_Query(
			array(
				'post_type'      => self::CPT,
				'post_status'    => array( 'publish', 'pending', 'draft', 'private', 'future' ),
				'meta_query'     => array( array( 'key' => 'recaptcha_unverified', 'compare' => 'EXISTS' ) ),
				'fields'         => 'ids',
				'posts_per_page' => 1,
			)
		);
		$active  = self::is_unverified_filter();
		$url     = add_query_arg( array( 'post_type' => self::CPT, 'ligare_rc' => 'unverified' ), admin_url( 'edit.php' ) );
		if ( $active && isset( $views['all'] ) ) {
			$views['all'] = str_replace( array( ' class="current"', 'aria-current="page"' ), '', $views['all'] );
		}
		$views['ligare_rc_unverified'] = '<a href="' . esc_url( $url ) . '"' . ( $active ? ' class="current" aria-current="page"' : '' ) . '>'
			. esc_html( 'reCAPTCHA未確認' ) . ' <span class="count">(' . (int) $q->found_posts . ')</span></a>';
		return $views;
	}

	private static function is_unverified_filter() {
		return isset( $_GET['ligare_rc'] ) && 'unverified' === sanitize_key( wp_unslash( $_GET['ligare_rc'] ) );
	}

	public function filter_list( $query ) {
		global $pagenow;
		if ( ! is_admin() || ! $query->is_main_query() || 'edit.php' !== $pagenow || self::CPT !== $query->get( 'post_type' ) || ! self::is_unverified_filter() ) {
			return;
		}
		$query->set( 'meta_query', array( array( 'key' => 'recaptcha_unverified', 'compare' => 'EXISTS' ) ) );
	}

	/* 一覧の各行に「通常に戻す」「要確認にする」 */
	public function row_actions( $actions, $post ) {
		if ( ! $post || self::CPT !== $post->post_type || 'trash' === $post->post_status || ! current_user_can( 'edit_post', $post->ID ) ) {
			return $actions;
		}
		$to  = get_post_meta( $post->ID, 'spam_suspect', true ) ? 'normal' : 'suspect';
		$url = wp_nonce_url(
			add_query_arg(
				array(
					'action' => 'ligare_satei_mark',
					'post'   => $post->ID,
					'to'     => $to,
				),
				admin_url( 'admin-post.php' )
			),
			'ligare_satei_mark_' . $post->ID
		);
		$actions['ligare_satei_mark'] = '<a href="' . esc_url( $url ) . '">' . esc_html( 'normal' === $to ? '通常に戻す' : '要確認にする' ) . '</a>';
		// 社内システムへまだ届いていない申込（1.0.7 以降に受けたものだけ）に「社内システムへ送り直す」
		$pm_state = get_post_meta( $post->ID, '_ligare_pm_state', true );
		if ( '' !== self::pm_secret() && in_array( $pm_state, array( 'pending', 'failed' ), true ) ) {
			$resend = wp_nonce_url(
				add_query_arg( array( 'action' => 'ligare_satei_pm_resend', 'post' => $post->ID ), admin_url( 'admin-post.php' ) ),
				'ligare_satei_pm_resend_' . $post->ID
			);
			$actions['ligare_satei_pm_resend'] = '<a href="' . esc_url( $resend ) . '">' . esc_html( '社内システムへ送り直す' ) . '</a>';
		}
		return $actions;
	}

	public function handle_mark() {
		$post_id = isset( $_GET['post'] ) ? absint( $_GET['post'] ) : 0;
		$to      = isset( $_GET['to'] ) ? sanitize_key( wp_unslash( $_GET['to'] ) ) : '';
		check_admin_referer( 'ligare_satei_mark_' . $post_id );
		$post = get_post( $post_id );
		if ( ! $post || self::CPT !== $post->post_type || ! current_user_can( 'edit_post', $post_id ) || ! in_array( $to, array( 'normal', 'suspect' ), true ) ) {
			wp_die( esc_html( 'この操作はできません。' ), '', array( 'response' => 403 ) );
		}
		$user = wp_get_current_user();
		$who  = $user->display_name ? $user->display_name : $user->user_login;
		$when = current_time( 'Y-m-d H:i' );
		if ( 'normal' === $to ) {
			// 理由（spam_reason）は記録として残し、要確認の印だけ外す
			delete_post_meta( $post_id, 'spam_suspect' );
			update_post_meta( $post_id, 'spam_cleared', $when . ' ' . $who );
		} else {
			update_post_meta( $post_id, 'spam_suspect', '1' );
			delete_post_meta( $post_id, 'spam_cleared' );
			if ( '' === (string) get_post_meta( $post_id, 'spam_reason', true ) ) {
				update_post_meta( $post_id, 'spam_reason', '手で要確認にした（' . $when . ' ' . $who . '）' );
			}
		}
		$back = wp_get_referer();
		wp_safe_redirect( $back ? $back : admin_url( 'edit.php?post_type=' . self::CPT ) );
		exit;
	}

	/* ---------- ChatGPT 広告（OpenAI）の計測 ---------- */

	private static function clean_pixel_id( $v ) {
		$v = preg_replace( '/[^A-Za-z0-9_-]/', '', (string) $v );
		return substr( $v, 0, 64 );
	}

	private function openai_pixel_id() {
		return self::clean_pixel_id( $this->options()['openai_pixel_id'] );
	}

	/* フォーム（ショートコード）のあるページか */
	private static function page_has_form() {
		if ( ! is_singular() ) {
			return false;
		}
		$post = get_queried_object();
		return ( $post instanceof WP_Post ) && has_shortcode( $post->post_content, 'ligare_satei_form' );
	}

	/* フォームのあるページの <head> の先頭近くに、ピクセルの設定を1回だけ出す。入力内容は渡さない */
	public function openai_pixel_head() {
		static $done = false;
		$id = $this->openai_pixel_id();
		if ( $done || '' === $id || ! self::page_has_form() ) {
			return;
		}
		$done = true;
		echo '<script>!function(w,d,s,u){if(w.oaiq)return;var q=function(){q.q.push(arguments)};q.q=[];w.oaiq=q;var j=d.createElement(s);j.async=1;j.src=u;var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(j,f);}(window,document,"script","https://bzrcdn.openai.com/sdk/oaiq.min.js");oaiq("init",{pixelId:' . wp_json_encode( $id ) . ',debug:false});</script>' . "\n";
	}

	/* 本当に申し込みが完了した画面（done・送信の印あり）でだけ、成果を1回送る。読み込み直しでは送らない */
	private function openai_lead_script() {
		static $done = false;
		if ( $done || '' === $this->openai_pixel_id() ) {
			return '';
		}
		$done = true;
		return '<script>(function(){if(!window.oaiq)return;var k="ligare_oai_lead",t=Date.now();try{var p=Number(sessionStorage.getItem(k));if(p&&t-p<600000)return;sessionStorage.setItem(k,String(t))}catch(e){}window.oaiq("measure","lead_created",{type:"customer_action"});})();</script>';
	}

	/*
	 * 広告の印をタブの中（sessionStorage）に覚える処理（1.0.8・LP と同じ決まり）。
	 * 同じタブの中で最初に来た広告を残す（2026-12-24 発注者決定）: もう覚えていれば上書きしない。まだ何も覚えていないときだけ、
	 * URL の印（規則どおりのクリックID か、空でない utm）を覚える。クッキー・長く残る保存（localStorage）は使わない。
	 * この JS には && を書かない（テーマによっては &#038;&#038; に変わって動かなくなるため）。固定の文字だけで、外から来た値は埋め込まない。
	 * LG.keep() は使う印（最初の印・無ければ今の URL の印・どちらも無ければ空）を返す。LG.kept=覚えていた印を使った / LG.hit=URL に印があった。
	 */
	private static function ad_keep_js() {
		return <<<'LIGAREJS'
var LG=(function(){var N=['utm_source','utm_medium','utm_campaign','utm_term','utm_content','gclid','gbraid','wbraid','yclid','oppref'],C={gclid:1,gbraid:1,wbraid:1,yclid:1,oppref:1},R=/^(?=[A-Za-z0-9._-]*[A-Za-z])[A-Za-z0-9._-]{1,256}$/,K='ligare_ad',S=null,g;try{S=window.sessionStorage;}catch(x){S=null;}var ok=function(k,x){if(typeof x!=='string'){return '';}x=x.trim();if(C[k]){return R.test(x)?x:'';}x=x.replace(/[\u0000-\u001f\u007f]/g,'').trim();return Array.from(x).slice(0,200).join('');};g={N:N,K:K,S:S,ok:ok,kept:false,hit:false,keep:function(){var d={},u={},i,v,o=null,q;g.kept=false;g.hit=false;if(window.URLSearchParams){q=new URLSearchParams(location.search);for(i=0;i<N.length;i++){v=ok(N[i],q.get(N[i]));if(v){u[N[i]]=v;g.hit=true;}}}if(S){try{o=JSON.parse(S.getItem(K)||'{}');}catch(x){o=null;}}if(o){if(typeof o==='object'){for(i=0;i<N.length;i++){v=ok(N[i],o[N[i]]);if(v){d[N[i]]=v;g.kept=true;}}}}if(g.kept){return d;}if(g.hit){if(S){try{S.setItem(K,JSON.stringify(u));}catch(x){}}return u;}return {};}};return g;})();
LIGAREJS;
	}

	/* フォームの無いページ（HP の記事など）でも、広告から来たときの印を覚える（1.0.8）。覚えるだけで、どこにも送らない */
	public function ad_keep_footer() {
		if ( is_admin() || is_feed() || ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ) {
			return;
		}
		echo '<script>(function(){try{' . self::ad_keep_js() . 'LG.keep();}catch(x){}})();</script>' . "\n"; // 固定の文字だけ
	}

	/* ---------- 表示 ---------- */

	public function enqueue() {
		wp_register_style( 'ligare-satei', plugins_url( 'form.css', __FILE__ ), array(), self::VERSION );
		// 送信前の入力確認（素の JS・ファイルは増やさずインラインで出す）
		wp_register_script( 'ligare-satei', false, array(), self::VERSION, true );
		wp_add_inline_script( 'ligare-satei', $this->inline_js() );
	}

	/**
	 * 電話番号の全角英数字・全角記号・ハイフン類を半角に直す。
	 */
	public static function normalize_tel( $tel ) {
		$tel = (string) $tel;
		if ( function_exists( 'mb_convert_kana' ) ) {
			$tel = mb_convert_kana( $tel, 'as', 'UTF-8' );
		} else {
			$tel = strtr(
				$tel,
				array(
					'０' => '0', '１' => '1', '２' => '2', '３' => '3', '４' => '4',
					'５' => '5', '６' => '6', '７' => '7', '８' => '8', '９' => '9',
					'－' => '-', '＋' => '+', '（' => '(', '）' => ')', '　' => ' ',
				)
			);
		}
		// 全角ハイフン以外のハイフン・ダッシュ・長音記号も「-」に
		$tel = str_replace( array( '‐', '‑', '‒', '–', '—', '―', '−', 'ー', 'ｰ', '﹣' ), '-', $tel );
		return trim( $tel );
	}

	/**
	 * 半角に直した電話番号の数字が10桁以上あるか。
	 */
	public static function is_valid_tel( $tel ) {
		return strlen( preg_replace( '/[^0-9]/', '', self::normalize_tel( $tel ) ) ) >= 10;
	}

	private function inline_js() {
		return <<<'JS'
(function () {
	var forms = document.querySelectorAll('.ligare-satei__form');
	if (!forms.length) { return; }
	function digits(v) {
		v = String(v || '').replace(/[０-９]/g, function (c) {
			return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
		});
		return v.replace(/[^0-9]/g, '');
	}
	function clear(form) {
		var old = form.querySelectorAll('.ligare-satei__field-error');
		for (var i = 0; i < old.length; i++) { old[i].parentNode.removeChild(old[i]); }
		var bad = form.querySelectorAll('[aria-invalid="true"]');
		for (var j = 0; j < bad.length; j++) { bad[j].removeAttribute('aria-invalid'); }
	}
	function mark(field, text) {
		var label = field.closest ? field.closest('label') : field.parentNode;
		var anchor = label || field;
		var p = document.createElement('p');
		p.className = 'ligare-satei__field-error';
		p.setAttribute('role', 'alert');
		p.textContent = text;
		anchor.parentNode.insertBefore(p, anchor.nextSibling);
		field.setAttribute('aria-invalid', 'true');
	}
	for (var k = 0; k < forms.length; k++) {
		(function (form) {
			form.setAttribute('novalidate', 'novalidate');
			form.addEventListener('submit', function (e) {
				clear(form);
				var name = form.querySelector('[name="name"]');
				var tel = form.querySelector('[name="tel"]');
				var consent = form.querySelector('[name="consent"]');
				var first = null;
				if (name && name.value.replace(/[\s　]/g, '') === '') {
					mark(name, 'お名前を入力してください。');
					first = first || name;
				}
				if (tel && digits(tel.value).length < 10) {
					mark(tel, '電話番号を、市外局番から数字10桁以上で入力してください（例：090-1234-5678）。');
					first = first || tel;
				}
				if (consent && !consent.checked) {
					mark(consent, '「個人情報の取り扱いに同意する」にチェックを入れてください。');
					first = first || consent;
				}
				if (first) {
					e.preventDefault();
					try { first.focus(); } catch (err) {}
					return;
				}
				// reCAPTCHA v3：送る直前に券をもらう。もらえない・遅いときは券なしで送る（取りこぼさない）
				var key = form.getAttribute('data-rc-sitekey');
				var box = form.querySelector('input[name="ligare_rc"]');
				if (!key || !box) { return; }
				e.preventDefault();
				if (form.getAttribute('data-rc-busy') === '1') { return; }
				form.setAttribute('data-rc-busy', '1');
				var btn = form.querySelector('.ligare-satei__submit');
				if (btn) { btn.disabled = true; }
				var sent = false;
				var t0 = Date.now();
				function go(token) {
					if (sent) { return; }
					sent = true;
					box.value = token ? String(token) : '';
					HTMLFormElement.prototype.submit.call(form);
				}
				setTimeout(function () { go(''); }, 4000);
				(function wait() {
					var g = window.grecaptcha;
					if (g && typeof g.ready === 'function') {
						try {
							g.ready(function () {
								try {
									g.execute(key, { action: 'satei_submit' }).then(go, function () { go(''); });
								} catch (err) { go(''); }
							});
						} catch (err) { go(''); }
					} else if (Date.now() - t0 < 3000) {
						setTimeout(wait, 200);
					} else {
						go('');
					}
				})();
			});
		})(forms[k]);
	}
	// 戻るボタンで戻ったとき、押せないままにしない
	window.addEventListener('pageshow', function () {
		for (var n = 0; n < forms.length; n++) {
			forms[n].removeAttribute('data-rc-busy');
			var b = forms[n].querySelector('.ligare-satei__submit');
			if (b) { b.disabled = false; }
		}
	});
})();
JS;
	}

	public function render_form( $atts ) {
		wp_enqueue_style( 'ligare-satei' );
		$o      = $this->options();
		$status = isset( $_GET['satei'] ) ? sanitize_key( $_GET['satei'] ) : '';
		$reason = isset( $_GET['satei_reason'] ) ? sanitize_key( $_GET['satei_reason'] ) : '';
		if ( ( 'thanks' === $status || 'done' === $status ) && empty( $_COOKIE['ligare_satei_sent'] ) ) {
			$this->log_bot( '完了画面を直接表示（' . $status . '）', get_the_title() );
		}
		$tel_href = 'tel:' . preg_replace( '/[^0-9+]/', '', $o['phone'] );

		ob_start();
		?>
		<div class="ligare-satei" id="satei">
			<?php if ( 'thanks' === $status || 'done' === $status ) : ?>
				<div class="ligare-satei__thanks">
					<p><strong>無料査定のお申し込みを受け付けました</strong></p>
					<p><?php echo nl2br( esc_html( $o['thanks_text'] ) ); ?></p>
				</div>
				<?php
				// GA4 の satei_submit と同じ数え方: 要確認（thanks）と、完了URLの直接表示（送信の印なし）では送らない
				if ( 'done' === $status && ! empty( $_COOKIE['ligare_satei_sent'] ) ) {
					echo $this->openai_lead_script(); // phpcs:ignore WordPress.Security.EscapeOutput -- 固定の文字列だけ
				}
				?>
			<?php else : ?>
				<?php
				wp_enqueue_script( 'ligare-satei' );
				$rc_sitekey = self::recaptcha_keys()['site'];
				if ( '' !== $rc_sitekey ) {
					self::enqueue_recaptcha( $rc_sitekey );
				}
				?>
				<?php if ( 'error' === $status && 'expired' === $reason ) : ?>
					<p class="ligare-satei__error">ページの有効期限が切れたため、送信できませんでした。お手数ですが、ページを読み込み直して、もう一度お送りください。</p>
				<?php elseif ( 'error' === $status ) : ?>
					<p class="ligare-satei__error">お名前と電話番号をご確認のうえ、もう一度お送りください。</p>
				<?php endif; ?>

				<h2 class="ligare-satei__title">無料査定を申し込む</h2>
				<p class="ligare-satei__lead"><strong>お名前と電話番号だけ</strong>でお送りいただけます（ほかは任意）。査定・ご相談は無料で、売却を前提にしません。しつこい電話はいたしません。</p>
				<p class="ligare-satei__phone">お電話でも承ります（<?php echo esc_html( $o['hours'] ); ?>）<a href="<?php echo esc_attr( $tel_href ); ?>"><?php echo esc_html( $o['phone'] ); ?></a></p>

				<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="ligare-satei__form"<?php echo '' !== $rc_sitekey ? ' data-rc-sitekey="' . esc_attr( $rc_sitekey ) . '"' : ''; ?>>
					<input type="hidden" name="action" value="ligare_satei_submit">
					<input type="hidden" name="source" value="<?php echo esc_attr( get_the_title() ); ?>">
					<input type="hidden" name="source_id" value="<?php echo esc_attr( (string) (int) get_the_ID() ); ?>">
					<input type="hidden" name="redirect" value="<?php echo esc_url( get_permalink() ); ?>">
					<?php wp_nonce_field( self::NONCE, self::NONCE ); ?>
					<?php $lg_t = time(); ?>
					<input type="hidden" name="ligare_t" value="<?php echo esc_attr( $lg_t ); ?>">
					<input type="hidden" name="ligare_ts" value="<?php echo esc_attr( hash_hmac( 'sha256', (string) $lg_t, self::bot_key() ) ); ?>">
					<input type="hidden" name="ligare_js" value="">
					<input type="hidden" name="ligare_gclid" value="">
					<?php foreach ( self::AD_KEYS as $lg_k ) : ?>
					<input type="hidden" name="<?php echo esc_attr( 'ligare_ad_' . $lg_k ); ?>" value="">
					<?php endforeach; ?>
					<?php if ( '' !== $rc_sitekey ) : ?>
					<input type="hidden" name="<?php echo esc_attr( self::RC_FIELD ); ?>" value="">
					<?php endif; ?>

					<label>お名前 <span class="req">必須</span>
						<input type="text" name="name" required autocomplete="name">
					</label>
					<label>電話番号 <span class="req">必須</span>
						<input type="tel" name="tel" required autocomplete="tel" inputmode="tel">
					</label>
					<label>物件の所在地 <span class="opt">任意</span>
						<input type="text" name="address" placeholder="例：世田谷区上馬4丁目" autocomplete="off">
					</label>
					<label>メールアドレス <span class="opt">任意</span>
						<input type="email" name="email" autocomplete="email">
					</label>
					<fieldset>
						<legend>ご希望の連絡方法 <span class="opt">任意</span></legend>
						<label class="inline"><input type="radio" name="contact" value="電話">電話</label>
						<label class="inline"><input type="radio" name="contact" value="メール">メール</label>
						<label class="inline"><input type="radio" name="contact" value="どちらでも" checked>どちらでも</label>
					</fieldset>
					<label>連絡のつきやすい時間帯 <span class="opt">任意</span>
						<input type="text" name="time" placeholder="例：平日の午後">
					</label>
					<label>ご要望・ご質問 <span class="opt">任意</span>
						<textarea name="message" rows="3"></textarea>
					</label>

					<div class="ligare-satei__hp" aria-hidden="true">
						<label>この欄は空のままにしてください<input type="text" name="<?php echo esc_attr( self::HONEYPOT ); ?>" tabindex="-1" autocomplete="off"></label>
					</div>

					<details class="ligare-satei__privacy">
						<summary>個人情報の取り扱いについて</summary>
						<p>ご入力いただいた個人情報は、無料査定のご連絡と、不動産に関するご相談への対応のためにのみ利用します。法令に基づく場合を除き、ご本人の同意なく第三者に提供することはありません。</p>
					</details>
					<label class="inline consent"><input type="checkbox" name="consent" value="1" required>個人情報の取り扱いに同意する</label>

					<p class="ligare-satei__notice">営業・売り込みを目的としたお問い合わせは、お断りしております。</p>
					<button type="submit" class="ligare-satei__submit">無料査定を申し込む</button>
					<?php /* この script には && を書かない（テーマによっては &#038;&#038; に変わって動かなくなるため） */ ?>
					<script>(function(f){if(!f){return;}var s=function(){var j=f.querySelector('input[name="ligare_js"]');if(j){j.value='1';}};['focusin','pointerdown','keydown','touchstart'].forEach(function(e){f.addEventListener(e,s,{once:true});});try{<?php echo self::ad_keep_js(); // 固定の文字だけ（外から来た値は入れない） ?>var d=LG.keep(),e,i,v;if(!LG.kept){if(!LG.hit){if(!d.gclid){try{v=LG.ok('gclid',LG.S?LG.S.getItem('ligare_gclid'):'');if(v){d.gclid=v;}}catch(x){}}}}for(i=0;i<LG.N.length;i++){e=f.querySelector('input[name="ligare_ad_'+LG.N[i]+'"]');if(e){e.value=d[LG.N[i]]?d[LG.N[i]]:'';}}e=f.querySelector('input[name="ligare_gclid"]');if(e){e.value=d.gclid?d.gclid:'';}}catch(x){}})(document.currentScript?document.currentScript.closest('form'):null);</script>
				</form>
			<?php endif; ?>
		</div>
		<?php
		return ob_get_clean();
	}

	/* ---------- 送信処理 ---------- */

	private static function bot_key() {
		return wp_salt( 'nonce' ) . 'ligare_satei_t';
	}

	/*
	 * reCAPTCHA v3 のキーを Contact Form 7 の設定から読む（オプション wpcf7 の recaptcha、
	 * または wp-config.php の WPCF7_RECAPTCHA_SITEKEY / WPCF7_RECAPTCHA_SECRET）。
	 * シークレットキーは Google への確認にだけ使い、画面・ログ・メールには出さない。
	 */
	private static function recaptcha_keys() {
		$site   = '';
		$secret = '';
		if ( class_exists( 'WPCF7_RECAPTCHA' ) && method_exists( 'WPCF7_RECAPTCHA', 'get_instance' ) ) {
			$service = WPCF7_RECAPTCHA::get_instance();
			if ( $service && method_exists( $service, 'get_sitekey' ) && method_exists( $service, 'get_secret' ) ) {
				$site   = (string) $service->get_sitekey();
				$secret = '' !== $site ? (string) $service->get_secret( $site ) : '';
			}
		}
		if ( '' === $site || '' === $secret ) {
			// Contact Form 7 が読めないときは、保存場所を直接見る
			$site   = '';
			$secret = '';
			$opt    = get_option( 'wpcf7' );
			if ( is_array( $opt ) && ! empty( $opt['recaptcha'] ) && is_array( $opt['recaptcha'] ) ) {
				foreach ( $opt['recaptcha'] as $k => $v ) {
					$site   = (string) $k;
					$secret = (string) $v;
					break;
				}
			}
		}
		if ( '' === $site || '' === $secret ) {
			return array( 'site' => '', 'secret' => '' );
		}
		return array( 'site' => $site, 'secret' => $secret );
	}

	/* Google の reCAPTCHA 部品。Contact Form 7 が読み込んでいればそれを使い、二重には読み込まない */
	private static function enqueue_recaptcha( $sitekey ) {
		if ( ! wp_script_is( 'google-recaptcha', 'registered' ) ) {
			wp_register_script(
				'google-recaptcha',
				add_query_arg( array( 'render' => $sitekey ), 'https://www.google.com/recaptcha/api.js' ),
				array(),
				'3.0',
				true
			);
		}
		wp_enqueue_script( 'google-recaptcha' );
	}

	/*
	 * Google に点数を問い合わせる。
	 * 戻り値 state: ok（しきい値以上）/ low（しきい値未満）/ unverified（確認できなかった＝通常として扱う）
	 */
	private function recaptcha_check() {
		$keys = self::recaptcha_keys();
		if ( '' === $keys['site'] ) {
			return array( 'state' => 'unverified', 'why' => 'キーが読めない' );
		}
		$token = isset( $_POST[ self::RC_FIELD ] ) ? sanitize_text_field( wp_unslash( $_POST[ self::RC_FIELD ] ) ) : '';
		if ( '' === $token ) {
			return array( 'state' => 'unverified', 'why' => '券なし' );
		}
		$res = wp_remote_post(
			'https://www.google.com/recaptcha/api/siteverify',
			array(
				'timeout' => 5,
				'body'    => array(
					'secret'   => $keys['secret'],
					'response' => $token,
				),
			)
		);
		if ( is_wp_error( $res ) || 200 !== (int) wp_remote_retrieve_response_code( $res ) ) {
			return array( 'state' => 'unverified', 'why' => '通信エラー' );
		}
		$body = json_decode( wp_remote_retrieve_body( $res ), true );
		if ( ! is_array( $body ) ) {
			return array( 'state' => 'unverified', 'why' => '通信エラー' );
		}
		if ( empty( $body['success'] ) ) {
			$codes = array();
			foreach ( (array) ( $body['error-codes'] ?? array() ) as $c ) {
				$c = sanitize_key( (string) $c );
				if ( '' !== $c ) {
					$codes[] = $c;
				}
			}
			return array( 'state' => 'unverified', 'why' => 'Googleの判定エラー' . ( $codes ? '：' . implode( ',', array_slice( $codes, 0, 3 ) ) : '' ) );
		}
		if ( isset( $body['action'] ) && self::RC_ACTION !== $body['action'] ) {
			return array( 'state' => 'unverified', 'why' => '用途が違う券' );
		}
		if ( ! isset( $body['score'] ) || ! is_numeric( $body['score'] ) ) {
			return array( 'state' => 'unverified', 'why' => '点数なし' );
		}
		$score = (float) $body['score'];
		return array(
			'state' => $score < self::RC_THRESHOLD ? 'low' : 'ok',
			// 0.30 → 0.3（四捨五入で 0.45 が 0.5 と表示されないよう小数2桁まで）
			'score' => rtrim( rtrim( number_format( $score, 2, '.', '' ), '0' ), '.' ),
		);
	}

	/* ボットと判断した送信・完了画面の直接表示を「ボット記録」に残す（お客様の申込には使わない） */
	private function log_bot( $reason, $source = '' ) {
		$count = wp_count_posts( 'ligare_satei_bot' );
		if ( $count && isset( $count->private ) && (int) $count->private > 5000 ) {
			return;
		}
		$ip    = sanitize_text_field( wp_unslash( $_SERVER['REMOTE_ADDR'] ?? '' ) );
		$ua    = sanitize_text_field( wp_unslash( $_SERVER['HTTP_USER_AGENT'] ?? '' ) );
		$ref   = esc_url_raw( wp_unslash( $_SERVER['HTTP_REFERER'] ?? '' ) );
		$gclid = sanitize_text_field( wp_unslash( $_POST['ligare_gclid'] ?? ( $_GET['gclid'] ?? '' ) ) );
		$post_id = wp_insert_post(
			array(
				'post_type'   => 'ligare_satei_bot',
				'post_status' => 'private',
				'post_title'  => $reason . ' / ' . $ip . ' / 広告経由:' . ( '' !== $gclid ? 'あり' : 'なし' ) . ' / ' . mb_substr( $ua, 0, 60 ),
			)
		);
		if ( $post_id && ! is_wp_error( $post_id ) ) {
			foreach ( compact( 'reason', 'ip', 'ua', 'ref', 'gclid', 'source' ) as $k => $v ) {
				update_post_meta( $post_id, $k, $v );
			}
		}
	}

	private static function mark_sent() {
		setcookie( 'ligare_satei_sent', '1', time() + 120, COOKIEPATH ? COOKIEPATH : '/', COOKIE_DOMAIN, is_ssl(), true );
	}

	/* 完了画面のURLを申込なしで直接開いたら、ボット記録に残して元のページへ戻す（計測に数えさせない） */
	public function guard_direct_thanks() {
		if ( is_admin() || ! isset( $_GET['satei'] ) ) {
			return;
		}
		$status = sanitize_key( wp_unslash( $_GET['satei'] ) );
		if ( ( 'thanks' !== $status && 'done' !== $status ) || ! empty( $_COOKIE['ligare_satei_sent'] ) ) {
			return;
		}
		$this->log_bot( '完了画面を直接表示（' . $status . '）', is_singular() ? get_the_title( get_queried_object_id() ) : '' );
		wp_safe_redirect( remove_query_arg( array( 'satei', 'satei_reason' ) ), 302 );
		exit;
	}

	/* ---------- 社内システムへの送信（1.0.7） ---------- */

	/* 鍵: wp-config.php に書いてあればそれだけを使う（短ければ送らない）。無ければ管理画面で入れた鍵（1.0.8） */
	private static function pm_secret() {
		if ( defined( 'LIGARE_PM_INQUIRY_SECRET' ) ) {
			$s = trim( (string) LIGARE_PM_INQUIRY_SECRET );
			return strlen( $s ) >= 32 ? $s : '';
		}
		$s = trim( (string) get_option( self::PM_SECRET_OPTION, '' ) );
		return 1 === preg_match( self::PM_SECRET_RE, $s ) ? $s : '';
	}

	/* 鍵がどこから来ているか（値は返さない）: config / config_invalid / option / none */
	private static function pm_secret_source() {
		if ( defined( 'LIGARE_PM_INQUIRY_SECRET' ) ) {
			return '' !== self::pm_secret() ? 'config' : 'config_invalid';
		}
		return '' !== self::pm_secret() ? 'option' : 'none';
	}

	private static function pm_url() {
		if ( defined( 'LIGARE_PM_INQUIRY_URL' ) ) {
			$u = esc_url_raw( (string) LIGARE_PM_INQUIRY_URL, array( 'https', 'http' ) );
			if ( '' !== $u ) {
				return $u;
			}
		}
		return self::PM_URL_DEFAULT;
	}

	/* 広告の印の値を検査する（LP と同じ規則）。合わないクリックIDは捨てる（切り詰めない） */
	private static function clean_ad( $key, $v ) {
		$v = is_string( $v ) ? trim( $v ) : '';
		if ( '' === $v ) {
			return '';
		}
		if ( in_array( $key, self::CLICK_ID_KEYS, true ) ) {
			return preg_match( self::CLICK_ID_RE, $v ) ? $v : '';
		}
		$v = preg_replace( '/[\x00-\x1F\x7F]/u', '', $v );
		return is_string( $v ) ? mb_substr( trim( $v ), 0, 200, 'UTF-8' ) : '';
	}

	private static function read_ad_from_post() {
		$ad = array();
		foreach ( self::AD_KEYS as $k ) {
			$raw = isset( $_POST[ 'ligare_ad_' . $k ] ) ? sanitize_text_field( wp_unslash( $_POST[ 'ligare_ad_' . $k ] ) ) : '';
			if ( 'gclid' === $k && '' === $raw ) {
				// 更新前のキャッシュのフォーム（隠し欄 ligare_gclid だけ）から届く分
				$raw = sanitize_text_field( wp_unslash( $_POST['ligare_gclid'] ?? '' ) );
			}
			$v = self::clean_ad( $k, $raw );
			if ( '' !== $v ) {
				$ad[ $k ] = $v;
			}
		}
		return $ad;
	}

	/* フォームを置いた公開ページの題名（番号が公開中の、このフォームのショートコードを含むページのときだけ。それ以外は空） */
	private static function trusted_source_title() {
		$pid  = isset( $_POST['source_id'] ) ? absint( wp_unslash( $_POST['source_id'] ) ) : 0;
		$page = $pid ? get_post( $pid ) : null;
		if ( ! $page || 'publish' !== $page->post_status || ! has_shortcode( (string) $page->post_content, 'ligare_satei_form' ) ) {
			return '';
		}
		return trim( wp_strip_all_tags( (string) get_post_field( 'post_title', $pid, 'raw' ) ) );
	}

	/* reCAPTCHA を確認できなかった理由（日本語）→ 社内システムの決まった値 */
	private static function unverified_code( $why ) {
		$why = (string) $why;
		if ( 'キーが読めない' === $why ) {
			return 'no_key';
		}
		if ( '券なし' === $why ) {
			return 'no_token';
		}
		if ( '通信エラー' === $why ) {
			return 'network';
		}
		if ( 0 === strpos( $why, 'Googleの判定エラー' ) ) {
			return 'google_error';
		}
		if ( '用途が違う券' === $why ) {
			return 'wrong_action';
		}
		if ( '点数なし' === $why ) {
			return 'no_score';
		}
		return null;
	}

	private static function pm_cut( $v, $max ) {
		$v = trim( (string) $v );
		return '' === $v ? null : mb_substr( $v, 0, $max, 'UTF-8' );
	}

	/* 送る中身（保存した申込から毎回同じ形で組み立てる。上限は社内システムの申込と同じ） */
	private static function pm_body( $post_id ) {
		$email = trim( (string) get_post_meta( $post_id, 'email', true ) );
		if ( '' === $email || strlen( $email ) > 254 ) {
			$email = null;
		}
		$contact = (string) get_post_meta( $post_id, 'contact', true );
		$pref    = null;
		if ( '電話' === $contact ) {
			$pref = 'phone';
		} elseif ( 'メール' === $contact ) {
			$pref = null !== $email ? 'email' : null;
		} elseif ( 'どちらでも' === $contact ) {
			$pref = 'either';
		}
		$review = get_post_meta( $post_id, '_ligare_pm_review', true );
		if ( ! is_array( $review ) ) {
			$review = array( 'suspect' => false, 'reasons' => array(), 'recaptchaScore' => null, 'recaptchaUnverified' => null );
		}
		$ad  = get_post_meta( $post_id, '_ligare_ad', true );
		$out = array();
		foreach ( self::AD_KEYS as $k ) {
			if ( is_array( $ad ) && isset( $ad[ $k ] ) ) {
				$v = self::clean_ad( $k, $ad[ $k ] );
				if ( '' !== $v ) {
					$out[ $k ] = $v;
				}
			}
		}
		$data = array(
			'v'               => 1,
			'id'              => (string) (int) $post_id,
			'submittedAt'     => get_post_time( 'Y-m-d\TH:i:s\Z', true, $post_id ),
			'name'            => self::pm_cut( get_post_field( 'post_title', $post_id, 'raw' ), 50 ),
			'phone'           => self::pm_cut( get_post_meta( $post_id, 'tel', true ), 40 ),
			'email'           => $email,
			'contactPref'     => $pref,
			'contactTime'     => self::pm_cut( get_post_meta( $post_id, 'time', true ), 60 ),
			'message'         => self::pm_cut( get_post_meta( $post_id, 'message', true ), 1000 ),
			'propertyAddress' => self::pm_cut( get_post_meta( $post_id, 'address', true ), 200 ),
			'sourcePage'      => self::pm_cut( get_post_meta( $post_id, '_ligare_source_title', true ), 200 ),
			'ad'              => (object) $out, // 空でも {}（[] にしない）
			'review'          => array(
				'suspect'             => ! empty( $review['suspect'] ),
				'reasons'             => array_values( array_filter( (array) ( $review['reasons'] ?? array() ), 'is_string' ) ),
				'recaptchaScore'      => isset( $review['recaptchaScore'] ) && is_numeric( $review['recaptchaScore'] ) ? (float) $review['recaptchaScore'] : null,
				'recaptchaUnverified' => isset( $review['recaptchaUnverified'] ) && is_string( $review['recaptchaUnverified'] ) ? $review['recaptchaUnverified'] : null,
			),
			'autoReplySent'   => '1' === get_post_meta( $post_id, '_ligare_auto_reply', true ),
		);
		return wp_json_encode( $data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES );
	}

	/* 新しい申込を送る（送れなければ「送信待ち」に残し、5分ごとに送り直す） */
	private static function pm_start( $post_id ) {
		if ( '' === self::pm_secret() ) {
			return;
		}
		update_post_meta( $post_id, '_ligare_pm_state', 'pending' );
		update_post_meta( $post_id, '_ligare_pm_first', time() );
		update_post_meta( $post_id, '_ligare_pm_tries', 0 );
		delete_post_meta( $post_id, '_ligare_pm_reason' );
		self::pm_send( $post_id );
	}

	private static function pm_fail( $post_id, $reason ) {
		update_post_meta( $post_id, '_ligare_pm_state', 'failed' );
		update_post_meta( $post_id, '_ligare_pm_reason', $reason );
	}

	/*
	 * 1回送る。結果: sent（届いた・前に届いていた）/ failed（形が違う・中身が違う・24時間送れなかった）/ pending（あとで送り直す）。
	 * 名前・電話・メール・鍵・署名はどこにも書き出さない（残すのは応答の番号と時刻だけ）。
	 */
	private static function pm_send( $post_id ) {
		$secret = self::pm_secret();
		if ( '' === $secret ) {
			return 'pending';
		}
		$body = self::pm_body( $post_id );
		if ( ! is_string( $body ) || '' === $body ) {
			self::pm_fail( $post_id, 'body' );
			return 'failed';
		}
		$ts  = (string) time();
		$res = wp_remote_post(
			self::pm_url(),
			array(
				'timeout'     => 3,
				'redirection' => 0,
				'sslverify'   => true,
				'headers'     => array(
					'Content-Type'       => 'application/json',
					'X-Ligare-Timestamp' => $ts,
					'X-Ligare-Signature' => 'v1=' . hash_hmac( 'sha256', 'v1.' . $ts . '.' . $body, $secret ),
				),
				'body'        => $body,
				'data_format' => 'body',
			)
		);
		$code = is_wp_error( $res ) ? 0 : (int) wp_remote_retrieve_response_code( $res );
		update_post_meta( $post_id, '_ligare_pm_tries', (int) get_post_meta( $post_id, '_ligare_pm_tries', true ) + 1 );
		update_post_meta( $post_id, '_ligare_pm_last', $code . ' ' . current_time( 'Y-m-d H:i' ) );
		if ( 200 === $code ) {
			$r = json_decode( (string) wp_remote_retrieve_body( $res ), true );
			if ( is_array( $r ) && isset( $r['result'] ) && in_array( $r['result'], array( 'accepted', 'duplicate' ), true ) ) {
				update_post_meta( $post_id, '_ligare_pm_state', 'sent' );
				delete_post_meta( $post_id, '_ligare_pm_reason' );
				return 'sent';
			}
		}
		if ( 422 === $code ) {
			self::pm_fail( $post_id, 'invalid' );
			return 'failed';
		}
		if ( 409 === $code ) {
			self::pm_fail( $post_id, 'conflict' );
			return 'failed';
		}
		$first = (int) get_post_meta( $post_id, '_ligare_pm_first', true );
		if ( $first > 0 && time() - $first >= self::PM_GIVE_UP ) {
			self::pm_fail( $post_id, 'expired' );
			return 'failed';
		}
		return 'pending';
	}

	public function pm_cron_schedules( $schedules ) {
		$schedules[ self::PM_SCHEDULE ] = array(
			'interval' => 300,
			'display'  => '5分ごと（社内システムへの送り直し）',
		);
		return $schedules;
	}

	/* 鍵があるときだけ5分ごとの送り直しを置く（鍵を外したら止める） */
	public function pm_ensure_cron() {
		$next = wp_next_scheduled( self::PM_CRON_HOOK );
		if ( '' === self::pm_secret() ) {
			if ( $next ) {
				wp_clear_scheduled_hook( self::PM_CRON_HOOK );
			}
			return;
		}
		if ( ! $next ) {
			wp_schedule_event( time() + 300, self::PM_SCHEDULE, self::PM_CRON_HOOK );
		}
	}

	public function pm_retry() {
		if ( '' === self::pm_secret() ) {
			return;
		}
		$ids = get_posts(
			array(
				'post_type'        => self::CPT,
				'post_status'      => 'any',
				'posts_per_page'   => self::PM_BATCH,
				'orderby'          => 'date',
				'order'            => 'ASC',
				'fields'           => 'ids',
				'meta_key'         => '_ligare_pm_state',
				'meta_value'       => 'pending',
				'no_found_rows'    => true,
				'suppress_filters' => true,
			)
		);
		foreach ( $ids as $id ) {
			self::pm_send( (int) $id );
		}
	}

	public static function pm_deactivate() {
		wp_clear_scheduled_hook( self::PM_CRON_HOOK );
	}

	/* 一覧の「社内システム」列 */
	private function pm_column( $post_id ) {
		$state = (string) get_post_meta( $post_id, '_ligare_pm_state', true );
		if ( '' === $state ) {
			echo '' === self::pm_secret() ? '<small>' . esc_html( '未設定' ) . '</small>' : '<small>' . esc_html( '—' ) . '</small>';
			return;
		}
		if ( 'sent' === $state ) {
			echo esc_html( '送信済み' );
			return;
		}
		if ( 'pending' === $state ) {
			echo '<span style="color:#8a6100;">' . esc_html( '送信待ち' ) . '</span><br><small>' . esc_html( (int) get_post_meta( $post_id, '_ligare_pm_tries', true ) . '回試した' ) . '</small>';
			return;
		}
		$labels = array(
			'invalid'  => '形が合わない（お名前に数字や@がある など）',
			'conflict' => '同じ番号で中身の違う申込が届いている',
			'expired'  => '24時間送れなかった',
			'body'     => '送る中身を作れなかった',
		);
		$why = (string) get_post_meta( $post_id, '_ligare_pm_reason', true );
		echo '<strong style="color:#b32d2e;">' . esc_html( '送れません' ) . '</strong><br><small>' . esc_html( $labels[ $why ] ?? '' ) . '</small>';
	}

	/* 「社内システムへ送り直す」（その場で1回送る。届かなければまた5分ごとに24時間送り直す） */
	public function handle_pm_resend() {
		$post_id = isset( $_GET['post'] ) ? absint( $_GET['post'] ) : 0;
		check_admin_referer( 'ligare_satei_pm_resend_' . $post_id );
		$post  = get_post( $post_id );
		$state = $post ? (string) get_post_meta( $post_id, '_ligare_pm_state', true ) : '';
		if ( ! $post || self::CPT !== $post->post_type || ! current_user_can( 'edit_post', $post_id ) || '' === self::pm_secret() || ! in_array( $state, array( 'pending', 'failed' ), true ) ) {
			wp_die( esc_html( 'この操作はできません。' ), '', array( 'response' => 403 ) );
		}
		self::pm_start( $post_id );
		$back = wp_get_referer();
		wp_safe_redirect( $back ? $back : admin_url( 'edit.php?post_type=' . self::CPT ) );
		exit;
	}

	public function handle_submit() {
		$redirect = isset( $_POST['redirect'] ) ? esc_url_raw( wp_unslash( $_POST['redirect'] ) ) : home_url( '/' );

		// nonce が無効（期限切れなど）→ 成功を装わず、読み込み直しを案内する
		if ( ! isset( $_POST[ self::NONCE ] ) || ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST[ self::NONCE ] ) ), self::NONCE ) ) {
			wp_safe_redirect( add_query_arg( array( 'satei' => 'error', 'satei_reason' => 'expired' ), $redirect ) . '#satei' );
			exit;
		}

		// ハニーポット（旧フォームの name="website" も、更新前のキャッシュから届く分として見る）
		$suspect = ! empty( $_POST[ self::HONEYPOT ] ) || ! empty( $_POST['website'] );

		$name    = sanitize_text_field( wp_unslash( $_POST['name'] ?? '' ) );
		$tel     = self::normalize_tel( sanitize_text_field( wp_unslash( $_POST['tel'] ?? '' ) ) );
		$address = sanitize_text_field( wp_unslash( $_POST['address'] ?? '' ) );
		$email   = sanitize_email( wp_unslash( $_POST['email'] ?? '' ) );
		$contact = sanitize_text_field( wp_unslash( $_POST['contact'] ?? '' ) );
		$time    = sanitize_text_field( wp_unslash( $_POST['time'] ?? '' ) );
		$message = sanitize_textarea_field( wp_unslash( $_POST['message'] ?? '' ) );
		$source  = sanitize_text_field( wp_unslash( $_POST['source'] ?? '' ) );
		$consent = ! empty( $_POST['consent'] );
		$ad      = self::read_ad_from_post();
		// 社内システムへ送る送信元ページの題名は、ブラウザが書ける source ではなく、フォームのある公開ページの本当の題名にする
		$source_title = self::trusted_source_title();

		// 人の操作の確認（入力時に JS が入れる印と、フォーム表示から送信までの秒数）
		$js_ok      = isset( $_POST['ligare_js'] ) && '1' === $_POST['ligare_js'];
		$lg_t       = isset( $_POST['ligare_t'] ) ? (int) $_POST['ligare_t'] : 0;
		$lg_sig     = sanitize_text_field( wp_unslash( $_POST['ligare_ts'] ?? '' ) );
		$time_ok    = $lg_t > 0 && hash_equals( hash_hmac( 'sha256', (string) $lg_t, self::bot_key() ), $lg_sig ) && ( time() - $lg_t ) >= 3;
		$bot_reason = array();
		$bot_codes  = array(); // 社内システムへ送る理由の決まった値（1.0.7）
		if ( $suspect ) {
			$bot_reason[] = '隠し欄に入力';
			$bot_codes[]  = 'honeypot';
		}
		if ( ! $js_ok ) {
			$bot_reason[] = '入力操作なし';
			$bot_codes[]  = 'no_js';
		}
		if ( ! $time_ok ) {
			$bot_reason[] = '送信が速すぎる';
			$bot_codes[]  = 'too_fast';
		}
		// reCAPTCHA v3：点数が低いときだけ要確認に足す。確認できなかったときは通常のまま（印だけ残す）
		$rc = $this->recaptcha_check();
		if ( 'low' === $rc['state'] ) {
			$bot_reason[] = 'reCAPTCHAの点数が低い（' . $rc['score'] . '）';
			$bot_codes[]  = 'recaptcha_low';
		}
		if ( $bot_reason ) {
			$suspect = true;
		}

		$tel_ok = self::is_valid_tel( $tel );
		if ( $suspect ) {
			// 隠し欄に入力あり：お名前と電話番号がそろっていなければボットとみなして捨てる（画面は thanks）
			if ( '' === $name || ! $tel_ok ) {
				$this->log_bot( implode( '・', $bot_reason ), $source );
				self::mark_sent();
				wp_safe_redirect( add_query_arg( 'satei', 'thanks', $redirect ) . '#satei' );
				exit;
			}
		} elseif ( '' === $name || ! $tel_ok || ! $consent ) {
			wp_safe_redirect( add_query_arg( 'satei', 'error', $redirect ) . '#satei' );
			exit;
		}

		// 管理画面に保存
		$post_id = wp_insert_post(
			array(
				'post_type'   => self::CPT,
				'post_status' => 'publish',
				'post_title'  => $name,
			)
		);
		if ( $post_id ) {
			foreach ( compact( 'tel', 'address', 'email', 'contact', 'time', 'message', 'source' ) as $k => $v ) {
				update_post_meta( $post_id, $k, $v );
			}
			update_post_meta( $post_id, 'ip', sanitize_text_field( $_SERVER['REMOTE_ADDR'] ?? '' ) );
			if ( $suspect ) {
				update_post_meta( $post_id, 'spam_suspect', '1' );
				update_post_meta( $post_id, 'spam_reason', implode( '・', $bot_reason ) );
			}
			if ( isset( $rc['score'] ) ) {
				update_post_meta( $post_id, 'recaptcha_score', $rc['score'] );
			}
			if ( 'unverified' === $rc['state'] ) {
				update_post_meta( $post_id, 'recaptcha_unverified', $rc['why'] );
			}
			if ( $ad ) {
				update_post_meta( $post_id, '_ligare_ad', wp_slash( $ad ) );
			}
			if ( '' !== $source_title ) {
				update_post_meta( $post_id, '_ligare_source_title', wp_slash( $source_title ) );
			}
			// 社内システムへ送るときの判定（受けた時点のものを固定で残す＝あとで「通常に戻す」を押しても送る中身は変わらない）
			update_post_meta(
				$post_id,
				'_ligare_pm_review',
				array(
					'suspect'             => (bool) $suspect,
					'reasons'             => $bot_codes,
					'recaptchaScore'      => isset( $rc['score'] ) ? (float) $rc['score'] : null,
					'recaptchaUnverified' => 'unverified' === $rc['state'] ? self::unverified_code( $rc['why'] ) : null,
				)
			);
		}

		// メール通知
		$o    = $this->options();
		$to   = array_map( 'trim', explode( ',', $o['notify_email'] ) );
		$subj = ( $suspect ? '【要確認】' : '' ) . '【無料査定】' . $name . ' 様' . ( $address ? '（' . $address . '）' : '' );
		$body = ( $suspect ? '※要確認：迷惑送信の疑いがあります（' . implode( '・', $bot_reason ) . "）。申込者への自動返信は送っていません。内容をご確認のうえ対応してください。\n\n" : '' )
			. "サイトから無料査定の申し込みがありました。\n\n"
			. "お名前：{$name}\n"
			. "電話番号：{$tel}\n"
			. "物件の所在地：{$address}\n"
			. "メール：{$email}\n"
			. "希望連絡方法：{$contact}\n"
			. "連絡のつきやすい時間帯：{$time}\n"
			. "ご要望：\n{$message}\n\n"
			. "送信元ページ：{$source}\n"
			. '受付日時：' . current_time( 'Y-m-d H:i' ) . "\n"
			. '管理画面：' . admin_url( 'edit.php?post_type=' . self::CPT ) . "\n";
		$headers = array( 'Content-Type: text/plain; charset=UTF-8' );
		if ( $email ) {
			$headers[] = 'Reply-To: ' . $email;
		}
		wp_mail( $to, $subj, $body, $headers );

		// 申込者への自動返信（メールがある場合・要確認のものには送らない）
		$auto_sent = false;
		if ( $email && ! $suspect ) {
			$auto_sent = (bool) wp_mail(
				$email,
				'【リガーレジャパン】無料査定のお申し込みを受け付けました',
				"{$name} 様\n\n無料査定のお申し込みありがとうございます。\n担当者より1営業日以内にご連絡いたします。\n\nお急ぎの場合は {$o['phone']}（{$o['hours']}）までお電話ください。\n\n株式会社リガーレジャパン\n",
				$headers
			);
		}

		// 社内システムへ送る（鍵があるときだけ・3秒で打ち切り。送れなくても申込はここまでで済んでいる＝あとで送り直す）
		if ( $post_id && ! is_wp_error( $post_id ) ) {
			update_post_meta( $post_id, '_ligare_auto_reply', $auto_sent ? '1' : '0' );
			self::pm_start( $post_id );
		}

		self::mark_sent();
		// ボットの疑いがない申込は done、要確認は thanks。GA4 の satei_submit は satei=done で数える
		wp_safe_redirect( add_query_arg( 'satei', $suspect ? 'thanks' : 'done', $redirect ) . '#satei' );
		exit;
	}
}

new Ligare_Satei_Form();
register_deactivation_hook( __FILE__, array( 'Ligare_Satei_Form', 'pm_deactivate' ) );
