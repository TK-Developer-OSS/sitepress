<?php
/**
 * PHP の値と NodePHP(TS)の値の変換。セルの入口と出口で使う。
 */
declare(strict_types=1);

namespace Sitepress;

use LogicPHP\LogicChain\JsArray;
use LogicPHP\LogicChain\JsObject;
use LogicPHP\LogicChain\Rt;
use LogicPHP\LogicChain\Undef;

final class Js
{
    /** PHP の配列・値を TS の値にする。添字が 0 からの連番の配列は Array、それ以外は object。 */
    public static function from(mixed $v): mixed
    {
        if ($v instanceof \stdClass) {
            // 空の連想配列(PHP では [] と区別できない)を object として渡すための印
            $o = new JsObject();
            foreach ((array)$v as $k => $x) {
                $o->p[$k] = self::from($x);
            }
            return $o;
        }
        if (is_array($v)) {
            if (array_is_list($v)) {
                return new JsArray(array_map([self::class, 'from'], $v));
            }
            $o = new JsObject();
            foreach ($v as $k => $x) {
                $o->p[$k] = self::from($x);
            }
            Rt::sortIntKeys($o);
            return $o;
        }
        return $v;
    }

    /**
     * TS の値を PHP の値にする。普通の object と配列と、文字列・数値・真偽値・null だけを受け付ける。
     * 関数・クラスのインスタンス・Map などは TypeError(セルに渡す値の書き間違いを早く知らせる)。
     */
    public static function to(mixed $v, int $depth = 0): mixed
    {
        if ($depth > 32) {
            throw Rt::err('RangeError', 'value is nested too deeply');
        }
        if ($v === Undef::U) {
            return null;
        }
        if ($v === null || is_string($v) || is_bool($v) || is_int($v)) {
            return $v;
        }
        if (is_float($v)) {
            if (!is_finite($v)) {
                throw Rt::err('TypeError', 'NaN or Infinity cannot be stored');
            }
            return $v;
        }
        if ($v instanceof JsArray) {
            $out = [];
            foreach ($v->a as $x) {
                $out[] = self::to($x, $depth + 1);
            }
            return $out;
        }
        if ($v instanceof JsObject && $v->c === null && $v->in === null) {
            $out = [];
            foreach ($v->p as $k => $x) {
                if (isset($v->hid[$k]) || (is_string($k) && str_starts_with($k, "\0"))) {
                    continue;
                }
                $out[(string)$k] = self::to($x, $depth + 1);
            }
            return $out;
        }
        throw Rt::err('TypeError', 'only plain objects, arrays, strings, numbers, booleans and null can be passed');
    }

    /** 引数 i 番目を object(連想配列)として受け取る。 */
    public static function objArg(array $a, int $i, string $what): array
    {
        $v = self::to(Rt::arg($a, $i));
        if (!is_array($v) || ($v !== [] && array_is_list($v))) {
            throw Rt::err('TypeError', "{$what}: an object is expected");
        }
        return $v;
    }

    public static function strArg(array $a, int $i, string $what): string
    {
        $v = Rt::arg($a, $i);
        if (!is_string($v)) {
            throw Rt::err('TypeError', "{$what}: a string is expected");
        }
        return $v;
    }

    public static function intArg(array $a, int $i, string $what): int
    {
        $v = Rt::arg($a, $i);
        if (is_string($v) && preg_match('/^[1-9][0-9]{0,15}$/', $v)) {
            return (int)$v;
        }
        if (is_float($v) && floor($v) === $v && abs($v) < 2 ** 53) {
            $v = (int)$v;
        }
        if (!is_int($v) || $v < 1) {
            throw Rt::err('TypeError', "{$what}: a positive integer id is expected");
        }
        return $v;
    }

    /** @return list<int> */
    public static function idsArg(array $a, int $i, string $what): array
    {
        $v = self::to(Rt::arg($a, $i));
        if (!is_array($v) || !array_is_list($v)) {
            throw Rt::err('TypeError', "{$what}: an array of ids is expected");
        }
        $ids = [];
        foreach ($v as $x) {
            $ids[] = self::intArg([$x], 0, $what);
        }
        return array_values(array_unique($ids));
    }
}
