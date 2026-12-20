<?php

namespace GlpiPlugin\Notifier;

/**
 * Admin-chosen starting values for the entity channel. A user's own saved
 * preferences always win; these only fill in for users without a row.
 */
class EntityDefaults
{
    public const TABLE = 'glpi_plugin_notifier_profiledefaults';

    public const INHERIT = -1;

    public const TYPES = ['ticket', 'change', 'problem'];

    private static ?array $overrides = null;

    public static function column(string $type): string
    {
        return 'notify_' . $type . '_entity';
    }

    public static function globalDefault(string $type): int
    {
        return Config::get('default_' . $type . '_entity');
    }

    public static function ensureSchema(): bool
    {
        global $DB;

        if ($DB->tableExists(self::TABLE)) {
            return true;
        }

        $charset   = \DBConnection::getDefaultCharset();
        $collation = \DBConnection::getDefaultCollation();

        $columns = '';
        foreach (self::TYPES as $type) {
            $columns .= '`' . self::column($type) . '` TINYINT NOT NULL DEFAULT ' . self::INHERIT . ",\n            ";
        }

        // Raw DDL: only hardcoded identifiers are interpolated.
        return (bool)$DB->doQuery("CREATE TABLE IF NOT EXISTS `" . self::TABLE . "` (
            `profiles_id` INT UNSIGNED NOT NULL,
            {$columns}PRIMARY KEY (`profiles_id`)
        ) ENGINE=InnoDB DEFAULT CHARSET={$charset} COLLATE={$collation} ROW_FORMAT=DYNAMIC");
    }

    /** @return array<int, array<string, int>> */
    public static function getOverrides(): array
    {
        global $DB;

        if (self::$overrides !== null) {
            return self::$overrides;
        }
        if (!$DB->tableExists(self::TABLE)) {
            return self::$overrides = [];
        }

        $out = [];
        foreach ($DB->request(['FROM' => self::TABLE]) as $row) {
            foreach (self::TYPES as $type) {
                $out[(int)$row['profiles_id']][self::column($type)] = self::normalize($row[self::column($type)] ?? self::INHERIT);
            }
        }
        return self::$overrides = $out;
    }

    public static function resolve(string $type, int $profiles_id, ?array $overrides = null): int
    {
        $overrides ??= self::getOverrides();
        $value = $overrides[$profiles_id][self::column($type)] ?? self::INHERIT;
        return $value === self::INHERIT ? self::globalDefault($type) : $value;
    }

    /** On when any of the user's profiles turns it on. */
    public static function forUser(int $users_id): array
    {
        $profiles  = self::profilesOf([$users_id])[$users_id] ?? [];
        $overrides = self::getOverrides();

        $out = [];
        foreach (self::TYPES as $type) {
            $on = 0;
            foreach ($profiles as $pid) {
                if (self::resolve($type, $pid, $overrides)) {
                    $on = 1;
                    break;
                }
            }
            $out[self::column($type)] = $on;
        }
        return $out;
    }

    /**
     * Who gets the default at dispatch: users without saved preferences,
     * judged by the profile that grants them rights in the item's entity.
     */
    public static function watcherCriteria(string $type, string $prefTable): array
    {
        global $DB;

        $col       = self::column($type);
        $userRule  = [$prefTable . '.' . $col => 1];
        $noPrefRow = [$prefTable . '.users_id' => null];

        if (!$DB->tableExists(self::TABLE)) {
            return self::globalDefault($type)
                ? ['OR' => [$userRule, $noPrefRow]]
                : $userRule;
        }

        $profileCol = self::TABLE . '.' . $col;
        $profileOn  = self::globalDefault($type)
            ? ['OR' => [[$profileCol => null], [$profileCol => [self::INHERIT, 1]]]]
            : [$profileCol => 1];

        return ['OR' => [$userRule, ['AND' => [$noPrefRow, $profileOn]]]];
    }

    public static function watcherJoin(): array
    {
        global $DB;

        if (!$DB->tableExists(self::TABLE)) {
            return [];
        }
        return [self::TABLE => ['ON' => [
            self::TABLE           => 'profiles_id',
            'glpi_profiles_users' => 'profiles_id',
        ]]];
    }

    public static function save(array $input): void
    {
        global $DB;

        if (!self::ensureSchema()) {
            return;
        }

        $known = array_keys(self::profiles());
        $DB->delete(self::TABLE, ['profiles_id' => ['>=', 0]]);

        foreach ($known as $pid) {
            $row = ['profiles_id' => $pid];
            $any = false;
            foreach (self::TYPES as $type) {
                $value = self::normalize($input[$pid][self::column($type)] ?? self::INHERIT);
                $row[self::column($type)] = $value;
                $any = $any || $value !== self::INHERIT;
            }
            if ($any) {
                $DB->insert(self::TABLE, $row);
            }
        }

        self::$overrides = null;
    }

    /** Overwrites the entity columns of users who already saved preferences. */
    public static function applyToExistingUsers(): int
    {
        global $DB;

        $prefTable = 'glpi_plugin_notifier_preferences';
        if (!$DB->tableExists($prefTable)) {
            return 0;
        }

        $users = [];
        foreach ($DB->request(['SELECT' => ['users_id'], 'FROM' => $prefTable]) as $row) {
            $users[] = (int)$row['users_id'];
        }
        if (empty($users)) {
            return 0;
        }

        $profilesByUser = self::profilesOf($users);
        $overrides      = self::getOverrides();
        $changed        = 0;

        foreach ($users as $uid) {
            $set = [];
            foreach (self::TYPES as $type) {
                if (!$DB->fieldExists($prefTable, self::column($type))) {
                    continue;
                }
                $on = 0;
                foreach ($profilesByUser[$uid] ?? [] as $pid) {
                    if (self::resolve($type, $pid, $overrides)) {
                        $on = 1;
                        break;
                    }
                }
                $set[self::column($type)] = $on;
            }
            if (!empty($set)) {
                $DB->update($prefTable, $set, ['users_id' => $uid]);
                $changed++;
            }
        }

        Notification::flushPreferencesCache();
        return $changed;
    }

    /** Only central profiles: the entity channel needs a technician right. */
    public static function profiles(): array
    {
        global $DB;

        $out = [];
        foreach (
            $DB->request([
                'SELECT' => ['id', 'name'],
                'FROM'   => 'glpi_profiles',
                'WHERE'  => ['interface' => 'central'],
                'ORDER'  => 'name',
            ]) as $row
        ) {
            $out[(int)$row['id']] = (string)$row['name'];
        }
        return $out;
    }

    public static function uninstall(): void
    {
        global $DB;

        if ($DB->tableExists(self::TABLE)) {
            $DB->doQueryOrDie('DROP TABLE `' . self::TABLE . '`', $DB->error());
        }
        self::$overrides = null;
    }

    /** @return array<int, int[]> */
    private static function profilesOf(array $users): array
    {
        global $DB;

        $users = array_values(array_filter(array_map('intval', $users)));
        if (empty($users)) {
            return [];
        }

        $out = [];
        foreach (
            $DB->request([
                'SELECT'   => ['users_id', 'profiles_id'],
                'DISTINCT' => true,
                'FROM'     => 'glpi_profiles_users',
                'WHERE'    => ['users_id' => $users],
            ]) as $row
        ) {
            $out[(int)$row['users_id']][] = (int)$row['profiles_id'];
        }
        return $out;
    }

    private static function normalize($value): int
    {
        $value = (int)$value;
        return in_array($value, [self::INHERIT, 0, 1], true) ? $value : self::INHERIT;
    }
}
